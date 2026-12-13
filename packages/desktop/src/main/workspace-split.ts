import { copyFile, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { isStringRecord, logger, parseWorkspaceName, validateConfig } from '@costgoblin/core';
import type { ProviderName, ProviderType, WorkspaceName } from '@costgoblin/core';
import { replaceFile } from './atomic-file.js';
import { isAbsentForAllProviders } from './handlers/dimensions-merge.js';
import { isEnoent } from './fs-errors.js';
import { buildFlatOrgTags, listOrgSidecars, MERGED_ORG_FILE, orgSidecarFileName, regenerateMergedOrgFile } from './org-merge.js';
import { createWorkspaceDirs, deleteWorkspaceDir, workspacePaths } from './workspace-env.js';
import type { PendingProviderMove } from './workspace-env.js';

/**
 * "Split this workspace": a workspace that reads several billing sources
 * becomes one workspace per source. A workspace holds one source now; mixed
 * ones made before that keep loading, and this is how they leave that state.
 *
 * The first provider stays in the workspace being split, with its baselines,
 * digest history and every other piece of workspace state. Each other provider
 * gets a new workspace named after it, holding a costgoblin.yaml with that
 * provider alone and copies of the other config files.
 *
 * Its synced data, `{dataDir}/{provider}/`, is NOT moved here. The app has
 * files open in the active workspace (DuckDB's reads, a sync in flight), and
 * Windows refuses to move a directory with an open file in it. The moves are
 * returned for the caller to queue in app-state.json, and
 * `resolveWorkspaceEnv` makes them on the next launch, before anything is
 * opened, as it does a rename of the active workspace.
 *
 * No Electron: path-based node:fs only, so it runs against a temp directory.
 */

/** The config files a new workspace gets a copy of, by the name each has
 *  there. costgoblin.yaml is written, not copied (one provider), and
 *  dimensions.yaml is filtered. */
const COPIED_CONFIG_FILES = {
  'cost-scope.yaml': 'costScopePath',
  'views.yaml': 'viewsPath',
  'org-tree.yaml': 'orgTreePath',
} as const satisfies Record<string, keyof SplitConfigPaths>;

/** budgets.yaml sits beside costgoblin.yaml (see `budgetsPath`). */
const BUDGETS_FILE = 'budgets.yaml';

/** State files a new workspace gets a copy of: AWS region names, which are
 *  not per provider. The org lookups are rebuilt from the provider's sidecar. */
const COPIED_STATE_FILES = ['region-names.json'] as const;

const FLAT_ORG_TAGS_FILE = 'org-account-tags.json';

export interface SplitProvider {
  readonly name: ProviderName;
  readonly type: ProviderType;
}

export interface ProviderMovePlan {
  readonly provider: ProviderName;
  readonly type: ProviderType;
  readonly workspace: WorkspaceName;
}

export interface WorkspaceSplitPlan {
  /** The provider that stays in the workspace being split. */
  readonly keep: ProviderName;
  readonly moves: readonly ProviderMovePlan[];
}

const MAX_WORKSPACE_NAME_LENGTH = 64;

/** `base`, or `base-2`, `base-3`… when that is taken. `taken` holds lowercase
 *  names: the workspaces root may be on a case-insensitive filesystem, and a
 *  directory there clashes with any casing of its name. A provider name is
 *  always a valid workspace name (they share one pattern), and so is a
 *  suffixed one once the base is cut to leave it room. */
export function freeWorkspaceName(base: string, taken: ReadonlySet<string>): WorkspaceName {
  if (!taken.has(base.toLowerCase())) return parseWorkspaceName(base);
  for (let n = 2; ; n++) {
    const suffix = `-${String(n)}`;
    const candidate = `${base.slice(0, MAX_WORKSPACE_NAME_LENGTH - suffix.length)}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return parseWorkspaceName(candidate);
  }
}

/** Which provider stays and where each other one goes. Throws for a
 *  workspace that already reads one source (or none). */
export function planWorkspaceSplit(providers: readonly SplitProvider[], takenNames: readonly string[]): WorkspaceSplitPlan {
  const [first, ...rest] = providers;
  if (first === undefined || rest.length === 0) {
    throw new Error('This workspace reads a single source already: there is nothing to split.');
  }
  const taken = new Set(takenNames.map(n => n.toLowerCase()));
  const moves = rest.map((provider): ProviderMovePlan => {
    const workspace = freeWorkspaceName(String(provider.name), taken);
    taken.add(workspace.toLowerCase());
    return { provider: provider.name, type: provider.type, workspace };
  });
  return { keep: first.name, moves };
}

function providerEntryName(entry: unknown): string | undefined {
  if (!isStringRecord(entry)) return undefined;
  const name = entry['name'];
  return typeof name === 'string' ? name : undefined;
}

/** The parsed costgoblin.yaml with only `providerName`'s entry left in its
 *  providers list. Every other top-level key (defaults, unknown keys) is kept
 *  as written. */
export function configWithOnlyProvider(raw: Readonly<Record<string, unknown>>, providerName: string): Record<string, unknown> {
  const providersValue: unknown = raw['providers'];
  const providers: readonly unknown[] = Array.isArray(providersValue) ? providersValue : [];
  const entry = providers.find(p => providerEntryName(p) === providerName);
  if (entry === undefined) throw new Error(`Unknown provider "${providerName}"`);
  const result = { ...raw, providers: [entry] };
  validateConfig(result);
  return result;
}

/** The parsed dimensions.yaml without the built-in dimensions a source of
 *  `type` cannot fill (the ones the wizard leaves out for it, see
 *  PROVIDER_ABSENT_DIMENSIONS). Anything that is not the expected shape is
 *  returned as it is: the load reports it, the split doesn't repair it. */
export function dimensionsForProviderType(raw: unknown, type: ProviderType): unknown {
  if (!isStringRecord(raw)) return raw;
  const builtIn: unknown = raw['builtIn'];
  if (!Array.isArray(builtIn)) return raw;
  const kept = builtIn.filter((d: unknown) => {
    if (!isStringRecord(d)) return true;
    const name = d['name'];
    return typeof name !== 'string' || !isAbsentForAllProviders(name, [type]);
  });
  return { ...raw, builtIn: kept };
}

/** The active workspace's config files, as the app reads them (a
 *  per-file override included). */
export interface SplitConfigPaths {
  readonly configPath: string;
  readonly dimensionsPath: string;
  readonly orgTreePath: string;
  readonly viewsPath: string;
  readonly costScopePath: string;
}

export interface WorkspaceSplitOptions {
  readonly workspacesRoot: string;
  /** The workspace being split: the active one. */
  readonly active: WorkspaceName;
  readonly paths: SplitConfigPaths;
  readonly stateDir: string;
}

export interface WorkspaceSplitResult {
  readonly keep: ProviderName;
  readonly moves: readonly ProviderMovePlan[];
  /** What `resolveWorkspaceEnv` moves on the next launch. */
  readonly pendingMoves: readonly PendingProviderMove[];
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf-8');
  } catch (err: unknown) {
    if (isEnoent(err)) return null;
    throw err;
  }
}

async function copyOptional(from: string, to: string): Promise<void> {
  try {
    await copyFile(from, to);
  } catch (err: unknown) {
    if (!isEnoent(err)) throw err;
  }
}

async function unlinkOptional(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err: unknown) {
    if (!isEnoent(err)) throw err;
  }
}

/** Rebuild the merged org lookups of a state directory from its sidecars:
 *  the merged org-accounts.json and the flat tags file read by the account
 *  tag fallback. With no sidecar left, both go: an account list of providers
 *  that moved out would name accounts this workspace has no data for. */
async function rebuildOrgLookups(stateDir: string): Promise<void> {
  const merged = await regenerateMergedOrgFile(stateDir);
  if (merged === null) {
    await unlinkOptional(join(stateDir, MERGED_ORG_FILE));
    await unlinkOptional(join(stateDir, FLAT_ORG_TAGS_FILE));
    return;
  }
  await writeFile(join(stateDir, FLAT_ORG_TAGS_FILE), buildFlatOrgTags(merged.accounts));
}

/** Writes one new workspace's config and state for `move`. */
async function populateWorkspace(
  options: WorkspaceSplitOptions,
  sourceConfig: Readonly<Record<string, unknown>>,
  move: ProviderMovePlan,
): Promise<void> {
  const target = workspacePaths(options.workspacesRoot, move.workspace);
  const sourceConfigDir = dirname(options.paths.configPath);

  await writeFile(join(target.configBase, 'costgoblin.yaml'), stringify(configWithOnlyProvider(sourceConfig, String(move.provider))), 'utf-8');

  const dimensionsRaw = await readOptional(options.paths.dimensionsPath);
  if (dimensionsRaw !== null) {
    let parsed: unknown;
    let parsedOk = true;
    try {
      parsed = parse(dimensionsRaw);
    } catch {
      parsedOk = false;
    }
    const contents = parsedOk ? stringify(dimensionsForProviderType(parsed, move.type)) : dimensionsRaw;
    await writeFile(join(target.configBase, 'dimensions.yaml'), contents, 'utf-8');
  }
  for (const [file, pathKey] of Object.entries(COPIED_CONFIG_FILES)) {
    await copyOptional(options.paths[pathKey], join(target.configBase, file));
  }
  await copyOptional(join(sourceConfigDir, BUDGETS_FILE), join(target.configBase, BUDGETS_FILE));

  for (const file of COPIED_STATE_FILES) {
    await copyOptional(join(options.stateDir, file), join(target.stateDir, file));
  }
  const sidecar = orgSidecarFileName(String(move.provider));
  const sidecarRaw = await readOptional(join(options.stateDir, sidecar));
  if (sidecarRaw !== null) {
    await writeFile(join(target.stateDir, sidecar), sidecarRaw);
    await rebuildOrgLookups(target.stateDir);
  }
}

/** The workspace being split, once its config lists the kept provider
 *  alone: its org lookups forget the providers that moved. Best-effort: a
 *  failure leaves account names of another source in the lookups, which the
 *  next org sync rewrites, and must not undo a split whose config is written. */
async function narrowActiveOrgLookups(options: WorkspaceSplitOptions, plan: WorkspaceSplitPlan): Promise<void> {
  try {
    const sidecars = await listOrgSidecars(options.stateDir);
    const moved = new Set(plan.moves.map(m => String(m.provider)));
    const leaving = sidecars.filter(s => moved.has(s.providerName));
    // A workspace from before per-provider org files has the merged file
    // alone, which belongs to its first provider: the one that stays.
    if (leaving.length === 0) return;
    for (const s of leaving) await unlink(join(options.stateDir, s.fileName));
    await rebuildOrgLookups(options.stateDir);
  } catch (err: unknown) {
    logger.warn(`Workspace split: could not update the org lookups of ${options.active}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Splits the active workspace into one workspace per provider (see the
 *  module comment). Until the active workspace's config is rewritten, a
 *  failure, that rewrite's included, removes the workspaces it created and
 *  leaves everything else as it was: the rewrite replaces the file whole, so
 *  a failed one (a full disk) never leaves it truncated. */
export async function splitWorkspace(options: WorkspaceSplitOptions): Promise<WorkspaceSplitResult> {
  const raw = await readFile(options.paths.configPath, 'utf-8');
  const parsed: unknown = parse(raw);
  if (!isStringRecord(parsed)) throw new Error('costgoblin.yaml is not a YAML object');
  // The loader's own check: a config the app can't open is never split.
  const config = validateConfig(parsed);
  const taken = await readdir(options.workspacesRoot);
  const plan = planWorkspaceSplit(config.providers.map(p => ({ name: p.name, type: p.type })), taken);

  const created: WorkspaceName[] = [];
  try {
    for (const move of plan.moves) {
      await createWorkspaceDirs(options.workspacesRoot, move.workspace);
      created.push(move.workspace);
      await populateWorkspace(options, parsed, move);
    }
    const narrowed = stringify(configWithOnlyProvider(parsed, String(plan.keep)));
    await replaceFile(options.paths.configPath, narrowed, { inPlaceFallback: false });
  } catch (err: unknown) {
    for (const name of created) await deleteWorkspaceDir(options.workspacesRoot, name).catch(() => undefined);
    throw err;
  }

  await narrowActiveOrgLookups(options, plan);

  const pendingMoves = plan.moves.map((m): PendingProviderMove => ({
    provider: String(m.provider),
    fromWorkspace: String(options.active),
    toWorkspace: String(m.workspace),
  }));
  return { keep: plan.keep, moves: plan.moves, pendingMoves };
}
