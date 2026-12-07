import { join } from 'node:path';
import { stringify } from 'yaml';
import type { DuckDBClient, RawRow } from '../duckdb-client.js';
import type { SupervisedDuckDBClient } from '../duckdb-supervisor.js';
import { LRUCache } from '../lru-cache.js';
import { QueryLog } from '../query-log.js';
import { awaitWithTimeout } from '../async-timeout.js';
import { DEFAULT_ROLLUP_CONCURRENCY } from '../duckdb-tuning.js';
import { RollupStore, type BuildPartitionSql, type RollupShape } from '../rollup-store.js';
import { ResourceRollupStore, type ResourceBuildSql } from '../resource-rollup-store.js';
import { PeriodDayIndex } from '../period-day-index.js';
import { isQueryEngineUnavailable } from '../query-engine-errors.js';
import { traceRootSpan, traceSpan, SPAN_OP, type SpanOptions } from '../telemetry/tracing.js';
import { BaselineStore, type BaselineEngineDeps } from '../baselines-store.js';
import { DigestStore } from '../digest-store.js';
import {
  applyRegionFriendlyNames,
  dimensionIdSet,
  loadConfig,
  loadDimensions,
  loadOrgTree,
  loadViews,
  loadCostScope,
  mergeBuiltInExclusionRules,
  migrateRetiredSeedViews,
  viewsConfigToYaml,
  buildRollupPartitionQuery,
  buildResourceRowsQuery,
  buildResourceTopQuery,
  resourceRollupDimensionColumns,
  computeShapeSignature,
  computeOrgAccountsDigest,
  rollupGrainColumns,
  readEtags,
  listLocalMonths,
  logger,
  isStringRecord,
  GCLOUD_ADC_LOGIN_COMMAND,
  GCLOUD_CLI_LOGIN_COMMAND,
  isCredentialError,
  readFocusAccountNames,
  describeGcpImpersonationFailure,
  isGcloudDownloadFailure,
  isGcloudCliAccountError,
  isGcpCredentialError,
  isGcpImpersonationError,
  isGcpKeyFileError,
  isGcpNetworkError,
  isS3SyncDownloadFailure,
  currencyConversionPlan,
  currencyCodes,
  withCurrencyConversion,
} from '@costgoblin/core';
import { buildAccountReverseMap } from './query-utils.js';
import { applyAccountNameTransforms } from './account-name-transforms.js';
import { CostScopeLoadError, costScopeForQueries } from './cost-scope-load.js';
import { mergeDefaultBuiltIns } from './dimensions-merge.js';
import type {
  Clock,
  CostGoblinConfig,
  CostScopeConfig,
  DimensionsConfig,
  OrgNode,
  ProviderAuth,
  ProviderConfig,
  ProviderName,
  ProviderSourceSpec,
  ProviderType,
  RegionEnrichment,
  SyncStatus,
  ViewsConfig,
} from '@costgoblin/core';

export interface IpcContext {
  readonly db: DuckDBClient;
  readonly syncClient: import('../sync-client.js').SyncClient;
  readonly configPath: string;
  readonly dimensionsPath: string;
  readonly orgTreePath: string;
  readonly viewsPath: string;
  readonly costScopePath: string;
  readonly dataDir: string;
  /** Root for per-workspace state JSONs (prefs, org lookups, baselines, telemetry outbox). */
  readonly stateDir: string;
  /** How the workspace paths were resolved — workspace mode enables the
   *  workspace-management IPC surface; pinned mode (env overrides) disables it. */
  readonly workspaceEnv: import('../workspace-env.js').WorkspaceEnv;
  /** The built DuckDB worker bundle — the MCP server spawns its own sandboxed
   *  instance from it (the shared `db` above is never used for MCP SQL). */
  readonly duckdbWorkerPath: string;
  /** The supervisor of the process `db` runs in. Absent where `db` is not a
   *  supervised process (the handler tests' in-process DuckDB). */
  readonly engine?: QueryEngineControl;
  /** "Now" for every window anchored on today: default query ranges, the
   *  Cost Scope preview, tag discovery, baselines, retention cutoffs. Pinned
   *  by COSTGOBLIN_NOW (e2e) so main agrees with the renderer's patched Date.
   *  Elapsed-time uses (query durations, sync scheduling, audit timestamps)
   *  read Date directly and must not take this. */
  readonly now: Clock;
  /** How many (resource, description) pairs each month adds to the resource
   *  rollup's heavy set. Defaults to RESOURCE_ROLLUP_PAIRS_PER_MONTH; tests
   *  lower it to exercise a rollup that leaves pairs out. */
  readonly resourceRollupPairsPerMonth?: number;
}

/** What the handlers need of the DuckDB process's supervisor
 *  (`duckdb-supervisor.ts`): its state, and how to start it again. */
export type QueryEngineControl = Pick<SupervisedDuckDBClient, 'getState' | 'onStateChanged' | 'onRestarted' | 'restart'>;

export interface OrgTreeConfig {
  readonly tree: readonly OrgNode[];
}

export interface AppState {
  config: CostGoblinConfig | null;
  dimensions: DimensionsConfig | null;
  orgTree: OrgTreeConfig | null;
  views: ViewsConfig | null;
  costScope: CostScopeConfig | null;
  syncStatuses: Record<string, SyncStatus>;
  accountMap: Map<string, string> | null;
  accountReverseMap: Map<string, readonly string[]> | null;
  regionMap: Map<string, RegionEnrichment> | null;
  orgAccountsPath: string | undefined | null;
}

export interface AppContext {
  readonly ctx: IpcContext;
  readonly state: AppState;
  readonly getConfig: () => Promise<CostGoblinConfig>;
  /** Raw user-facing dimensions config — used by the editor IPC handlers
   *  (the alias textarea must show ONLY user aliases, not the SSM-derived
   *  region name entries we splice in for queries). */
  readonly getDimensions: () => Promise<DimensionsConfig>;
  /** Dimensions enriched for query-time use: Region's aliases get the
   *  SSM-derived friendly names mixed in. Use this in every query handler. */
  readonly getQueryDimensions: () => Promise<DimensionsConfig>;
  readonly getOrgTreeConfig: () => Promise<OrgTreeConfig>;
  readonly getViews: () => Promise<ViewsConfig>;
  /** cost-scope.yaml as on disk (merged with the built-in rules): rejects
   *  when the file is missing or doesn't load. For the Cost Scope editor and
   *  bundles, which tell those two apart. */
  readonly getCostScope: () => Promise<CostScopeConfig>;
  /** The cost scope for query-time use: the defaults while cost-scope.yaml
   *  doesn't exist; a CostScopeLoadError when it exists but doesn't load, so
   *  no query runs without the user's metric and exclusion rules. Use this
   *  in every query handler. */
  readonly getQueryCostScope: () => Promise<CostScopeConfig>;
  readonly getAccountMap: () => Promise<Map<string, string>>;
  readonly getAccountReverseMap: () => Promise<Map<string, readonly string[]>>;
  readonly getRegionMap: () => Promise<Map<string, RegionEnrichment>>;
  readonly getOrgAccountsPath: () => Promise<string | undefined>;
  /** First configured provider's name, or null while onboarding (no config /
   *  empty providers). #516 phase-2 keeps single-provider semantics — every
   *  data-path consumer keys off this until multi-provider orchestration
   *  lands. */
  readonly getFirstProviderName: () => Promise<ProviderName | null>;
  /** ProviderSourceSpec list for QueryContextOptions: each configured
   *  provider with its on-disk months for `tier`.
   *  Empty while onboarding. */
  readonly getQueryProviders: (tier: 'daily' | 'hourly') => Promise<readonly ProviderSourceSpec[]>;
  /** Build-affecting shape signature for a dimensions config, for a rollup of a
   *  provider of `providerType` — compare against rollupStore.getBuiltSignature()
   *  to tell if the built rollup matches a grain. */
  readonly signatureForDimensions: (dims: DimensionsConfig, providerType: ProviderType) => Promise<string>;
  readonly queryLog: QueryLog;
  /** Persistent per-period pre-aggregated rollup backing dashboard queries. */
  readonly rollupStore: RollupStore;
  /** The heaviest (resource, description) pairs' rows, for the tables grouped
   *  by them. Built after the rollup, from the same raw files and scope. */
  readonly resourceRollupStore: ResourceRollupStore;
  /** Settles once the resource rollup builds started so far are done. */
  readonly awaitResourceRollup: () => Promise<void>;
  /** Local-only cost baselines: discovery, drift, savings (issue #412). */
  readonly baselineStore: BaselineStore;
  /** The query/config capabilities the baseline store needs to recompute. */
  readonly baselineEngineDeps: BaselineEngineDeps;
  /** Re-discover + recompute all baselines (fire-and-forget). Hooked into the
   *  post-sync rollup-maintenance step. */
  readonly recomputeBaselines: () => void;
  /** The "What changed" digest, and what its scans already announced. */
  readonly digestStore: DigestStore;
  /** Look for unusual spend in what a daily sync just pulled, once the
   *  rollup re-roll that sync started has settled (fire-and-forget). The
   *  store announces what is new to its `onFound` listeners. */
  readonly scanDigest: () => void;
  readonly runQuery: (sql: string) => Promise<RawRow[]>;
  readonly runPreparedQuery: (sql: string, params: readonly unknown[], materialized?: boolean) => Promise<RawRow[]>;
  readonly invalidateConfig: () => void;
  readonly invalidateDimensions: () => void;
  readonly invalidateViews: () => void;
  readonly invalidateCostScope: () => void;
  readonly warmupBase: () => void;
  /** Re-roll the rollup partitions for the periods a sync changed. */
  readonly maintainRollup: (changedPeriods: readonly string[]) => void;
  /** Stop starting rollup builds, the resource rollup's included: a warmup
   *  then serves the partitions that are built and valid and builds none, and
   *  a sync drops the months it changed instead of re-rolling them. For when
   *  the DuckDB process keeps dying: the builds are the heaviest work the app
   *  starts on its own, so they wait until the user asks for them. Not saved:
   *  a relaunch builds again. */
  readonly pauseRollupBuilds: () => void;
  /** Build on its own again, starting with what was held back. */
  readonly resumeRollupBuilds: () => void;
  readonly rollupBuildsPaused: () => boolean;
  /** Resolve once the latest cost_base warmup settles (true if the base is
   *  ready, false if it timed out or no base was built). Lets the renderer
   *  hold the startup prewarm until the in-memory base exists, so those probes
   *  don't race the materialize with concurrent raw-parquet scans. */
  readonly awaitWarmup: (timeoutMs: number) => Promise<boolean>;
  readonly clearAllCaches: () => Promise<void>;
}

async function loadAccountCsv(
  rawDir: string,
  fs: typeof import('node:fs/promises'),
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const entries = await fs.readdir(rawDir);
    const csvFile = entries.find(e => e.toLowerCase().endsWith('.csv') && e.toLowerCase().includes('account'));
    if (csvFile !== undefined) {
      const content = await fs.readFile((await import('node:path')).join(rawDir, csvFile), 'utf-8');
      const lines = content.split('\n').filter(l => l.trim().length > 0);
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (line === undefined) continue;
        const cols = line.split(',').map(c => c.replaceAll(/^"|"$/g, '').trim());
        const id = cols[0] ?? '';
        const name = cols[4] ?? '';
        if (id.length > 0 && name.length > 0) map.set(id, name);
      }
    }
  } catch { /* no raw dir */ }
  return map;
}

function extractAccountTagEntry(acct: unknown): { id: string; tags: Record<string, string>; ouPath: string } | null {
  if (!isStringRecord(acct)) return null;
  const id = acct['id'];
  const tags = acct['tags'];
  if (typeof id !== 'string' || !isStringRecord(tags)) return null;
  const stringTags: Record<string, string> = {};
  for (const [k, v] of Object.entries(tags)) {
    if (typeof v === 'string') stringTags[k] = v;
  }
  const ouPath = typeof acct['ouPath'] === 'string' ? acct['ouPath'] : '';
  return { id, tags: stringTags, ouPath };
}

async function generateFlatOrgTags(baseDir: string, flatPath: string): Promise<string | undefined> {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  try {
    const raw = await fs.readFile(path.join(baseDir, 'org-accounts.json'), 'utf-8');
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return undefined; }
    if (!isStringRecord(parsed) || !Array.isArray(parsed['accounts'])) return undefined;
    const tagLookup: { id: string; tags: Record<string, string> }[] = [];
    for (const acct of parsed['accounts']) {
      const entry = extractAccountTagEntry(acct);
      if (entry !== null) tagLookup.push(entry);
    }
    await fs.writeFile(flatPath, JSON.stringify(tagLookup));
    return flatPath;
  } catch {
    return undefined;
  }
}

export function createAppContext(ctx: IpcContext): AppContext {
  const state: AppState = {
    config: null,
    dimensions: null,
    orgTree: null,
    views: null,
    costScope: null,
    syncStatuses: {},
    accountMap: null,
    accountReverseMap: null,
    regionMap: null,
    orgAccountsPath: null,
  };

  async function getConfig(): Promise<CostGoblinConfig> {
    if (state.config !== null) return state.config;
    const config = await loadConfig(ctx.configPath);
    state.config = config;
    return config;
  }

  async function getDimensions(): Promise<DimensionsConfig> {
    if (state.dimensions !== null) return state.dimensions;
    const dimensions = await loadDimensions(ctx.dimensionsPath);
    // Fill in any missing default built-ins for users whose dimensions.yaml
    // predates them. Existing entries are kept intact — we only add, never
    // modify. The additions are in-memory; the next dimensions:save-config
    // persists them to disk. Provider types gate the additions: a workspace
    // whose every provider lacks a dimension (e.g. GCP + service_category)
    // must not have it re-added, or the wizard's omission is silently undone.
    // Best-effort — a fresh install with no config yet imposes no restriction.
    const providerTypes = await getConfig()
      .then(c => c.providers.map(p => p.type))
      .catch((): ProviderType[] => []);
    const merged = mergeDefaultBuiltIns(dimensions, providerTypes);
    state.dimensions = merged;
    return merged;
  }

  async function getOrgTreeConfig(): Promise<OrgTreeConfig> {
    if (state.orgTree !== null) return state.orgTree;
    const orgTree = await loadOrgTree(ctx.orgTreePath);
    state.orgTree = orgTree;
    return orgTree;
  }

  // Current dimension ids exempt live `tag_user_*`-shaped dimensions from the
  // CUR-era renames (see migrateLegacyDimensionId). Tolerates a missing/broken
  // dimensions config (fresh install): ungated is the pre-#515 behavior.
  async function getLiveDimensionIds(): Promise<ReadonlySet<string> | undefined> {
    return getDimensions().then(dimensionIdSet, () => undefined);
  }

  async function getViews(): Promise<ViewsConfig> {
    if (state.views !== null) return state.views;
    const loaded = await loadViews(ctx.viewsPath, await getLiveDimensionIds());
    // A file seeded before the question-led dashboards still holds the retired
    // per-widget showcase set. Swap it for the current built-ins and write the
    // result back so views.yaml matches what the app shows. Temp file plus
    // rename: this write runs unprompted on every upgraded install, and a
    // truncated views.yaml fails validation, which leaves the user looking at
    // a load error instead of their dashboards until they fix it. A failed
    // write only means the migration re-runs on the next load.
    const { config: views, changed } = migrateRetiredSeedViews(loaded);
    if (changed) {
      const fs = await import('node:fs/promises');
      const { randomUUID } = await import('node:crypto');
      // Unique per call: two overlapping first loads must not share (and
      // truncate) one temp file.
      const tmpPath = `${ctx.viewsPath}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(tmpPath, stringify(viewsConfigToYaml(views)));
        await fs.rename(tmpPath, ctx.viewsPath);
      } catch (err: unknown) {
        logger.warn(`views: could not persist the dashboard migration: ${err instanceof Error ? err.message : String(err)}`);
        await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      }
    }
    state.views = views;
    return views;
  }

  async function getCostScope(): Promise<CostScopeConfig> {
    if (state.costScope !== null) return state.costScope;
    const loaded = await loadCostScope(ctx.costScopePath, await getLiveDimensionIds());
    const merged = mergeBuiltInExclusionRules(loaded);
    state.costScope = merged;
    return merged;
  }

  // Set when a rollup warmup or maintenance failed on cost-scope.yaml, which
  // leaves the rollup unloaded or without a sync's months until the next
  // warmup: the first query that can apply the cost scope again starts it.
  let rollupWaitsForCostScope = false;
  // See AppContext.pauseRollupBuilds.
  let rollupBuildsPaused = false;

  async function getQueryCostScope(): Promise<CostScopeConfig> {
    const costScope = await costScopeForQueries(getCostScope);
    if (rollupWaitsForCostScope) triggerWarmup();
    return costScope;
  }

  function logRollupFailure(step: string, err: unknown): void {
    if (err instanceof CostScopeLoadError) rollupWaitsForCostScope = true;
    logger.warn(`${step}: ${err instanceof Error ? err.message : String(err)}`);
  }

  /** The names each `focus` provider's last syncs read from its files. A
   *  config that doesn't load has none: the queries report that themselves. */
  async function focusAccountNames(): Promise<Map<string, string>> {
    const config = await getConfig().catch(() => null);
    const folders = (config?.providers ?? []).filter(provider => provider.type === 'focus');
    const perProvider = await Promise.all(folders.map(provider => readFocusAccountNames(ctx.dataDir, provider.name)));
    // In config order: a later provider's name for an id wins.
    return new Map(perProvider.flatMap(names => [...names]));
  }

  async function getAccountMap(): Promise<Map<string, string>> {
    if (state.accountMap !== null) return state.accountMap;
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const baseDir = ctx.stateDir;

    const dimensions = await getDimensions();
    const accountDim = dimensions.builtIn.find(d => d.field === 'account_id');
    const preferOrg = accountDim?.useOrgAccounts === true;
    const tagKey = accountDim?.accountNameFromTag;

    const fromOrg = () => loadOrgAccountsMap(ctx.stateDir, tagKey);
    const fromCsv = () => loadAccountCsv(path.join(baseDir, 'raw'), fs);

    const primary = preferOrg ? await fromOrg() : await fromCsv();
    const fallback = preferOrg ? await fromCsv() : await fromOrg();
    const raw = new Map(primary.size > 0 ? primary : fallback);
    // A folder of FOCUS files names its own accounts (an Azure subscription
    // is a GUID otherwise). Below the org data and the CSV: a name the user
    // synced or wrote wins over the export's.
    for (const [id, name] of await focusAccountNames()) {
      if (!raw.has(id)) raw.set(id, name);
    }

    const map = applyAccountNameTransforms(raw, accountDim?.normalize, accountDim?.nameStripPatterns);

    if (map.size > 0) {
      logger.info(`Loaded account mapping (${preferOrg ? 'org-data' : 'csv'} preferred): ${String(map.size)} accounts`);
    }
    state.accountMap = map;
    return map;
  }

  function forgetAccountNames(): void {
    state.accountMap = null;
    state.accountReverseMap = null;
  }

  async function getAccountReverseMap(): Promise<Map<string, readonly string[]>> {
    if (state.accountReverseMap !== null) return state.accountReverseMap;
    const accountMap = await getAccountMap();
    const reverseMap = buildAccountReverseMap(accountMap);
    state.accountReverseMap = reverseMap;
    return reverseMap;
  }

  async function getOrgAccountsPath(): Promise<string | undefined> {
    if (state.orgAccountsPath !== null) return state.orgAccountsPath;
    const path = await import('node:path');
    const fs = await import('node:fs/promises');
    const baseDir = ctx.stateDir;
    const flatPath = path.join(baseDir, 'org-account-tags.json');
    let result: string | undefined;
    try {
      // Probe the existing flat file's schema — older builds wrote {id, tags}
      // only, but the OU Path fallback needs an `ouPath` field. Regenerate if
      // missing so DuckDB can resolve `ouPath AS fallback_…`.
      const raw = await fs.readFile(flatPath, 'utf-8');
      const parsed: unknown = JSON.parse(raw);
      const hasOuPath = Array.isArray(parsed)
        && (parsed.length === 0 || (isStringRecord(parsed[0]) && 'ouPath' in parsed[0]));
      result = hasOuPath ? flatPath : await generateFlatOrgTags(baseDir, flatPath);
    } catch {
      result = await generateFlatOrgTags(baseDir, flatPath);
    }
    state.orgAccountsPath = result;
    return result;
  }

  function parseRegionEntries(regions: Record<string, unknown>, map: Map<string, RegionEnrichment>): void {
    for (const [code, info] of Object.entries(regions)) {
      if (!isStringRecord(info)) continue;
      const longName = info['longName'];
      if (typeof longName !== 'string' || longName.length === 0) continue;
      const country = typeof info['country'] === 'string' ? info['country'] : '';
      const continent = typeof info['continent'] === 'string' ? info['continent'] : '';
      map.set(code, { longName, country, continent });
    }
  }

  async function getRegionMap(): Promise<Map<string, RegionEnrichment>> {
    if (state.regionMap !== null) return state.regionMap;
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const map = new Map<string, RegionEnrichment>();
    try {
      const raw = await fs.readFile(path.join(ctx.stateDir, 'region-names.json'), 'utf-8');
      const parsed: unknown = JSON.parse(raw);
      if (isStringRecord(parsed) && isStringRecord(parsed['regions'])) {
        parseRegionEntries(parsed['regions'], map);
      }
    } catch { /* no region sync yet */ }
    state.regionMap = map;
    return map;
  }

  async function getQueryDimensions(): Promise<DimensionsConfig> {
    const dims = await getDimensions();
    const regionMap = await getRegionMap();
    return applyRegionFriendlyNames(dims, regionMap);
  }

  // First configured provider, or null during onboarding. Cached via
  // getConfig's own cache.
  async function getFirstProvider(): Promise<ProviderConfig | null> {
    const config = await getConfig().catch(() => null);
    return config?.providers[0] ?? null;
  }

  async function getFirstProviderName(): Promise<ProviderName | null> {
    return (await getFirstProvider())?.name ?? null;
  }

  // Which days each billing period's files hold: a period holds days of other
  // months too, so a range reads by these (`periodsForRange`). The day-list
  // queries run as builds do: every query waits on them, so a view's cancel
  // must not reach them.
  const periodDayIndex = new PeriodDayIndex({
    dataDir: ctx.dataDir,
    runQuery: (sql) => ctx.db.runBuildQuery(sql),
    isEngineFailure: isQueryEngineUnavailable,
  });

  // ProviderSourceSpec list for QueryContextOptions: EVERY configured
  // provider with its own on-disk months and the days they hold, in config
  // order. [] while onboarding (queries against an empty list throw in
  // buildSource, but every handler already early-returns on empty period
  // availability).
  async function getQueryProviders(tier: 'daily' | 'hourly'): Promise<readonly ProviderSourceSpec[]> {
    const config = await getConfig().catch(() => null);
    if (config === null) return [];
    const specs = await Promise.all(config.providers.map(async provider => {
      const availablePeriods = await listLocalMonths(ctx.dataDir, provider.name, tier);
      // The currency is read from the daily files only: the hourly ones are
      // the same billing account's, and far larger to read for it.
      const dailyPeriods = tier === 'daily' ? availablePeriods : await listLocalMonths(ctx.dataDir, provider.name, 'daily');
      const [periodDays, dailyCurrencies] = await Promise.all([
        periodDayIndex.daysFor(provider, tier, availablePeriods),
        periodDayIndex.currenciesFor(provider, 'daily', dailyPeriods),
      ]);
      return {
        spec: { name: provider.name, type: provider.type, availablePeriods, periodDays, billingCurrencies: tier === 'daily' ? dailyCurrencies : undefined },
        dailyCurrencies,
        dailyPeriods,
      };
    }));
    // Whether a provider's files carry the rate to convert them is read only
    // where it can matter: a workspace whose files are in one currency, as
    // most are, converts nothing.
    const mixes = currencyCodes(specs.flatMap(s => s.dailyCurrencies)).length > 1;
    const rateless = mixes
      ? await Promise.all(specs.map(s => periodDayIndex.ratelessCurrenciesFor(s.spec, 'daily', s.dailyPeriods)))
      : [];
    // Which providers are converted is decided from the daily files, for
    // both tiers: an hourly read of a workspace that mixes currencies adds
    // up in the same one as its daily reads.
    const plan = currencyConversionPlan(specs.map((s, i) => ({
      name: s.spec.name, type: s.spec.type, billingCurrencies: s.dailyCurrencies, ratelessCurrencies: rateless[i],
    })));
    return withCurrencyConversion(specs.map(s => s.spec), plan);
  }

  // Static span options, hoisted out of the per-call closures so a query/build
  // with tracing OFF (the common case) allocates nothing on the hot path.
  const QUERY_SPAN: SpanOptions = { name: 'duckdb.query', op: SPAN_OP.dbQuery, attributes: { 'db.system': 'duckdb' } };
  const PREPARED_QUERY_SPAN: SpanOptions = { name: 'duckdb.query', op: SPAN_OP.dbQuery, attributes: { 'db.system': 'duckdb', 'db.prepared': true } };
  const ROLLUP_BUILD_SPAN: SpanOptions = { name: 'rollup.build', op: SPAN_OP.rollupBuild };

  const queryLog = new QueryLog();
  const rollupStore = new RollupStore({
    dataDir: ctx.dataDir,
    // Sync closure over the config cache: every store entry point runs after
    // an awaited getConfig() (via provider-aware probes/month listings), so
    // the throw is a programming-error guard, not a user-visible state.
    providerName: () => {
      const name = state.config?.providers[0]?.name;
      if (name === undefined) throw new Error('No provider configured');
      return name;
    },
    // The store's own small queries (a built partition's row count) are part
    // of its build, so they run as one: on the pool, a count queued behind a
    // view's slow queries was cancelled by the next click, and the month whose
    // file had just been written was left out of the rollup.
    runQuery: (sql) => ctx.db.runBuildQuery(sql),
    // Partition builds run on a fresh, disposable connection (flat per-build
    // time) and fan out up to buildConcurrency at a time. Defaults to 2 (kept
    // low so a rebuild stays gentle on the UI); the persisted Performance
    // override is applied at startup (main.ts) and live via perf:set.
    runBuild: (sql) => traceSpan(ROLLUP_BUILD_SPAN, () => ctx.db.runBuildQuery(sql)),
    buildConcurrency: DEFAULT_ROLLUP_CONCURRENCY,
  });
  const resourceRollupStore = new ResourceRollupStore({
    dataDir: ctx.dataDir,
    providerName: () => {
      const name = state.config?.providers[0]?.name;
      if (name === undefined) throw new Error('No provider configured');
      return name;
    },
    // Its own small queries (the heavy set, a tail read, a row count) are
    // steps of a build, as the rollup store's are: on the pool they queue
    // behind a view's slow queries, where the next navigation cancels them.
    runQuery: (sql) => ctx.db.runBuildQuery(sql),
    runBuild: (sql) => traceSpan(ROLLUP_BUILD_SPAN, () => ctx.db.runBuildQuery(sql)),
    buildConcurrency: DEFAULT_ROLLUP_CONCURRENCY,
    ...(ctx.resourceRollupPairsPerMonth === undefined ? {} : { pairsPerMonth: ctx.resourceRollupPairsPerMonth }),
  });
  const resultCache = new LRUCache<string, RawRow[]>(50);

  const wrappedRunQuery = queryLog.wrapQuery((sql, onStarted) => ctx.db.runQuery(sql, onStarted));
  const wrappedRunPreparedQuery = queryLog.wrapPreparedQuery((sql, params, onStarted) => ctx.db.runPreparedQuery(sql, params, onStarted));

  const inflightQueries = new Map<string, Promise<RawRow[]>>();

  function dedup(key: string, run: () => Promise<RawRow[]>): Promise<RawRow[]> {
    const existing = inflightQueries.get(key);
    if (existing !== undefined) return existing;
    const promise = run();
    inflightQueries.set(key, promise);
    // Callers get `promise` itself and handle its rejection. Not `.finally()`:
    // that returns a second promise which re-rejects, and with nothing to
    // handle it every failed or cancelled query became an unhandled rejection
    // in main. The identity check stops a query that clearAllCaches() dropped
    // from evicting a newer one under the same key when it settles late.
    const cleanup = (): void => {
      if (inflightQueries.get(key) === promise) inflightQueries.delete(key);
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  const runQuery = (sql: string): Promise<RawRow[]> => {
    const cached = resultCache.get(sql);
    if (cached !== undefined) return Promise.resolve(cached);
    return dedup(sql, async () => {
      const result = await traceSpan(QUERY_SPAN, () => wrappedRunQuery(sql));
      if (result.length > 0) resultCache.set(sql, result);
      return result;
    });
  };

  const runPreparedQuery = (sql: string, params: readonly unknown[], materialized?: boolean): Promise<RawRow[]> => {
    const key = `${sql}\0${JSON.stringify(params)}`;
    const cached = resultCache.get(key);
    if (cached !== undefined) {
      const id = queryLog.start(sql, params, materialized === true);
      queryLog.markRunning(id);
      queryLog.complete(id, cached.length, true);
      return Promise.resolve(cached);
    }
    return dedup(key, async () => {
      const result = await traceSpan(PREPARED_QUERY_SPAN, () => wrappedRunPreparedQuery(sql, params, materialized));
      if (result.length > 0) resultCache.set(key, result);
      return result;
    });
  };

  // The same query, never kept in the result cache: for the digest's scans.
  // One returns a row per dimension value per day (tens of thousands of rows
  // on a large workspace), and the cache is bounded by entries, not by size:
  // stepping through a year of weeks would hold them all in this process.
  const runUncachedPreparedQuery = (sql: string, params: readonly unknown[], materialized?: boolean): Promise<RawRow[]> =>
    dedup(`${sql}\0${JSON.stringify(params)}`, () => traceSpan(PREPARED_QUERY_SPAN, () => wrappedRunPreparedQuery(sql, params, materialized)));

  // Full build-affecting shape signature for an arbitrary dimensions config.
  // The single source of truth for both the built rollup's signature (via
  // getRollupShape) and the what-if estimate's "does this grain match what's
  // built" check — keeping them on one code path so they can never drift (a
  // drift would silently make the estimate's matched-check always false).
  // computeShapeSignature ignores aliases/labels/region-enrichment, so the raw
  // editor `candidate` and the query-enriched dims hash identically for the same
  // enabled grain. The provider type picks how its columns are read, which the
  // stored values depend on.
  async function signatureForDimensions(dimensions: DimensionsConfig, providerType: ProviderType): Promise<string> {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const costScope = await getQueryCostScope();
    let orgRaw = '';
    try { orgRaw = await fs.readFile(path.join(ctx.stateDir, 'org-accounts.json'), 'utf-8'); } catch { /* no org sync yet */ }
    return computeShapeSignature({
      providerType,
      dimensions,
      costMetric: costScope.costMetric,
      rules: costScope.rules,
      marketplaceAttribution: costScope.marketplaceAttribution,
      orgAccountsDigest: computeOrgAccountsDigest(orgRaw),
    });
  }

  async function getRollupShape(providerType: ProviderType): Promise<RollupShape> {
    const dimensions = await getQueryDimensions();
    const signature = await signatureForDimensions(dimensions, providerType);
    return { signature, grainDimensions: rollupGrainColumns(dimensions) };
  }

  async function buildRollupSqlFor(provider: ProviderConfig): Promise<BuildPartitionSql> {
    const dimensions = await getQueryDimensions();
    const orgPath = await getOrgAccountsPath();
    const accountReverseMap = await getAccountReverseMap();
    const costScope = await getQueryCostScope();
    return (period, outPath) => Promise.resolve(buildRollupPartitionQuery(period, 'daily', outPath, {
      dataDir: ctx.dataDir, dimensions, orgAccountsPath: orgPath, accountReverseMap, costScope,
      providers: [{ name: provider.name, type: provider.type }],
    }));
  }

  async function buildResourceSqlFor(provider: ProviderConfig, dimensions: DimensionsConfig): Promise<ResourceBuildSql> {
    const opts = {
      dataDir: ctx.dataDir,
      dimensions,
      orgAccountsPath: await getOrgAccountsPath(),
      accountReverseMap: await getAccountReverseMap(),
      costScope: await getQueryCostScope(),
      providers: [{ name: provider.name, type: provider.type }],
    };
    return {
      top: (period, outPath, pairs) => buildResourceTopQuery(period, 'daily', outPath, opts, pairs),
      rows: (period, outPath, heavyPath) => buildResourceRowsQuery(period, 'daily', outPath, heavyPath, opts),
    };
  }

  // Bring the resource rollup in line with the raw files: a no-op when it is
  // already built from them. `changed` months are rebuilt whatever their stamp.
  async function maintainResourceRollup(changed: readonly string[]): Promise<void> {
    // Paused with the rollup's own builds (see AppContext.pauseRollupBuilds).
    // The months it holds stay served; one a sync changed stays marked stale,
    // so it reads raw and is rebuilt by the first build after the pause.
    if (rollupBuildsPaused) return;
    // What follows reads the dimensions and the cost scope: a drop while it
    // does means they may be the ones just replaced.
    const epoch = resourceRollupStore.currentEpoch();
    try {
      const provider = await getFirstProvider();
      if (provider === null) return;
      const dimensions = await getQueryDimensions();
      // The rollup's own signature covers everything a build reads here too:
      // dimensions, metric, exclusion rules, marketplace, org accounts.
      const shape = {
        signature: await signatureForDimensions(dimensions, provider.type),
        dimensionColumns: resourceRollupDimensionColumns(dimensions),
      };
      const sql = await buildResourceSqlFor(provider, dimensions);
      const periods = await listLocalMonths(ctx.dataDir, provider.name, 'daily');
      const etagsByPeriod = await readEtags(ctx.dataDir, provider.name, 'daily').catch((err: unknown) => {
        logger.warn(`resource-rollup: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      });
      await resourceRollupStore.maintain({ periods, changed, etagsByPeriod, shape, sql, epoch });
    } catch (err: unknown) {
      logRollupFailure('resource-rollup', err);
    }
  }

  // Resource rollup builds run one after another, each once `after` (the
  // rollup build it follows) has settled, so the two never compete for the
  // same cores and memory.
  let resourceRollupWork: Promise<void> = Promise.resolve();
  function scheduleResourceRollup(after: Promise<unknown>, changed: readonly string[] = []): void {
    const settled = Promise.all([resourceRollupWork, after.then(() => undefined, () => undefined)]);
    resourceRollupWork = settled.then(() => maintainResourceRollup(changed));
  }

  // Warm-load the persisted rollup: validate the manifest against the current
  // shape + raw etags (fast, sets readiness), then BACKGROUND-build any missing
  // or stale daily partitions (recent months first). Never blocks the app.
  async function warmupRollup(): Promise<void> {
    try {
      const provider = await getFirstProvider();
      if (provider === null) { rollupStore.markSettled(); return; }
      const shape = await getRollupShape(provider.type);
      // Rejects if the sidecar can't be read (catch below): validating against
      // `{}` would mark every partition stale and stamp the rebuilds with that
      // hash, so the next warmup would rebuild them all again.
      const etags = await readEtags(ctx.dataDir, provider.name, 'daily');
      const validation = await rollupStore.loadAndValidate(shape, etags);
      const available = await listLocalMonths(ctx.dataDir, provider.name, 'daily');
      const toBuild = available.filter(p => !validation.validPeriods.has(p)).sort((a, b) => b.localeCompare(a));
      if (toBuild.length === 0) {
        rollupStore.markSettled();
        scheduleResourceRollup(Promise.resolve());
        return;
      }
      // Paused: the months validated above are served, the others read raw.
      if (rollupBuildsPaused) { rollupStore.markSettled(); return; }
      const buildSql = await buildRollupSqlFor(provider);
      // Wrap the fire-and-forget rebuild in a transaction of its own (the span is
      // tied to the promise, so it stays open until the background builds
      // settle), mirroring rollup.maintain — the rollup.build child spans nest
      // under it.
      const built = traceRootSpan(
        { name: 'rollup.warmup', op: SPAN_OP.rollupWarmup, attributes: { 'rollup.periods': toBuild.length } },
        () => rollupStore.maintainPeriods(toBuild, buildSql, etags, shape),
      ).then(() => { resultCache.clear(); });
      scheduleResourceRollup(built);
      void built;
    } catch (err: unknown) {
      rollupStore.markSettled();
      logRollupFailure('rollup-warmup', err);
    }
  }

  // Re-roll only the periods a sync changed (file replace), then drop cached
  // results so dashboards re-render from the fresh partitions.
  async function maintainRollupForPeriods(changed: readonly string[]): Promise<void> {
    // Their raw files are no longer the ones the resource rollup was built
    // from. It is rebuilt once this re-roll settles, whatever became of it.
    resourceRollupStore.markStale(changed);
    let settle: () => void = () => undefined;
    scheduleResourceRollup(new Promise<void>((resolve) => { settle = resolve; }), changed);
    try {
      const provider = await getFirstProvider();
      if (provider === null) return;
      const available = await listLocalMonths(ctx.dataDir, provider.name, 'daily');
      const periods = changed.filter(p => available.includes(p));
      if (periods.length === 0) return;
      if (rollupBuildsPaused) {
        // Their partitions were built from files the sync replaced, and
        // nothing rebuilds them now: dropped, so these months read raw.
        await Promise.all(periods.map(period => rollupStore.deletePeriod(period)));
        resultCache.clear();
        return;
      }
      const shape = await getRollupShape(provider.type);
      // These months' raw files just changed, so they're rebuilt even when the
      // etags can't be read (null) — stamped unverified, which the next warmup
      // rebuilds. An unloaded store serves nothing and can't load without them.
      const etags = await readEtags(ctx.dataDir, provider.name, 'daily').catch((err: unknown) => {
        logger.warn(`rollup-maintain: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      });
      if (!rollupStore.isReady()) {
        // Queries read raw, so drop the results cached from the replaced files.
        if (etags === null) { resultCache.clear(); return; }
        await rollupStore.loadAndValidate(shape, etags);
      }
      const buildSql = await buildRollupSqlFor(provider);
      await traceRootSpan(
        { name: 'rollup.maintain', op: SPAN_OP.rollupMaintain, attributes: { 'rollup.periods': periods.length } },
        () => rollupStore.maintainPeriods(periods, buildSql, etags, shape, { force: true }),
      );
      resultCache.clear();
    } catch (err: unknown) {
      // The raw files changed whatever failed (a cost-scope.yaml that doesn't
      // load stops this before any re-roll): drop results cached from them.
      resultCache.clear();
      logRollupFailure('rollup-maintain', err);
    } finally {
      settle();
    }
  }

  // The re-rolls the syncs so far started, so a digest scan can wait for the
  // partitions it is about to read. Never rejects: a re-roll logs its failure.
  let rollupMaintenance: Promise<void> = Promise.resolve();
  function maintainRollup(changedPeriods: readonly string[]): void {
    const settled = Promise.all([rollupMaintenance, maintainRollupForPeriods(changedPeriods)]);
    rollupMaintenance = settled.then(() => undefined, () => undefined);
  }

  let warmupInFlight: Promise<void> = Promise.resolve();
  function triggerWarmup(): void {
    // This warmup is the one a failure on cost-scope.yaml was waiting for:
    // the cost scope it reads must not start yet another.
    rollupWaitsForCostScope = false;
    warmupInFlight = warmupRollup().catch(() => undefined);
  }

  // A dimensions save always drops the rollup (so queries fall back to raw
  // immediately — correct) but the full re-roll is expensive. The dimensions
  // view autosaves on every toggle/reorder, so a burst of edits would otherwise
  // kick one full rebuild each. Coalesce the rebuild: invalidate right away,
  // debounce the warmup so a burst settles into a single re-roll.
  const ROLLUP_REROLL_DEBOUNCE_MS = 800;
  let rerollTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleRollupReroll(): void {
    void rollupStore.invalidate().then(() => { resultCache.clear(); });
    void resourceRollupStore.invalidate();
    if (rerollTimer !== null) clearTimeout(rerollTimer);
    rerollTimer = setTimeout(() => { rerollTimer = null; triggerWarmup(); }, ROLLUP_REROLL_DEBOUNCE_MS);
  }

  const baselineStore = new BaselineStore(ctx.stateDir, ctx.now);
  const baselineEngineDeps: BaselineEngineDeps = {
    dataDir: ctx.dataDir,
    stateDir: ctx.stateDir,
    getFirstProviderName,
    getQueryProviders,
    getQueryDimensions,
    getCostScope: getQueryCostScope,
    getAccountMap,
    getAccountReverseMap,
    getOrgTreeConfig,
    runPreparedQuery,
    rollupStore,
  };

  const digestStore = new DigestStore({
    dataDir: ctx.dataDir,
    statePath: join(ctx.stateDir, 'digest.json'),
    now: ctx.now,
    getQueryProviders,
    getQueryDimensions,
    getQueryCostScope,
    getAccountMap,
    getAccountReverseMap,
    getOrgAccountsPath,
    runPreparedQuery: runUncachedPreparedQuery,
    rollupStore,
  });
  function scanDigest(): void {
    void rollupMaintenance
      .then(() => digestStore.scan())
      .catch((err: unknown) => { logger.warn(`digest: scan failed: ${err instanceof Error ? err.message : String(err)}`); });
  }

  return {
    ctx,
    state,
    getConfig,
    getDimensions,
    getQueryDimensions,
    getOrgTreeConfig,
    getViews,
    getCostScope,
    getQueryCostScope,
    getAccountMap,
    getAccountReverseMap,
    getRegionMap,
    getOrgAccountsPath,
    getFirstProviderName,
    getQueryProviders,
    signatureForDimensions,
    queryLog,
    rollupStore,
    resourceRollupStore,
    awaitResourceRollup: () => resourceRollupWork,
    runQuery,
    runPreparedQuery,
    invalidateConfig: () => { state.config = null; },
    invalidateDimensions: () => {
      state.dimensions = null; state.accountMap = null; state.accountReverseMap = null; state.regionMap = null; state.orgAccountsPath = null;
      // A dimensions change can alter the rollup grain/projection → drop the
      // persisted rollup and rebuild under the new shape-signature (debounced).
      scheduleRollupReroll();
    },
    invalidateViews: () => { state.views = null; },
    invalidateCostScope: () => {
      state.costScope = null;
      void resourceRollupStore.invalidate();
      void rollupStore.invalidate().then(() => { resultCache.clear(); triggerWarmup(); });
    },
    // Both follow a sync that changed data, which is also when a `focus`
    // provider's account names change: read them again.
    warmupBase: () => { forgetAccountNames(); resultCache.clear(); triggerWarmup(); },
    maintainRollup: (changedPeriods: readonly string[]) => { forgetAccountNames(); maintainRollup(changedPeriods); },
    pauseRollupBuilds: () => { rollupBuildsPaused = true; },
    resumeRollupBuilds: () => {
      rollupBuildsPaused = false;
      resultCache.clear();
      triggerWarmup();
    },
    rollupBuildsPaused: () => rollupBuildsPaused,
    baselineStore,
    baselineEngineDeps,
    recomputeBaselines: () => { void baselineStore.recompute(baselineEngineDeps); },
    digestStore,
    scanDigest,
    awaitWarmup: async (timeoutMs: number): Promise<boolean> => {
      await awaitWithTimeout(warmupInFlight, timeoutMs);
      return rollupStore.isReady();
    },
    clearAllCaches: async (): Promise<void> => {
      // Builds too: the rollup they write is invalidated below.
      ctx.db.cancelAllQueries();
      inflightQueries.clear();
      // Invalidate the rollup FIRST, while the provider config the store's
      // providerName closure reads is still populated. Nulling state.config
      // before this made the enqueued rollup-dir deletion throw 'No provider
      // configured', rejecting remove-provider, bundle import and snapshot pull
      // after they had already applied their changes.
      // Both before the first await: invalidate() bumps a store's epoch at
      // once, and until then the builds cancelled above would go on to their
      // next month, reading what this caller is about to drop.
      const resourceRollupDropped = resourceRollupStore.invalidate();
      await rollupStore.invalidate();
      await resourceRollupDropped;
      state.config = null;
      state.dimensions = null;
      state.accountMap = null;
      state.accountReverseMap = null;
      state.regionMap = null;
      state.orgAccountsPath = null;
      state.views = null;
      state.costScope = null;
      resultCache.clear();
      triggerWarmup();
    },
  };
}

/** Read org-accounts.json and return an id→name map. When tagKey is set,
 *  each account's "name" is the value of that tag; accounts missing the tag
 *  fall back to the Name field. The OU Path sentinel routes to the
 *  account's `ouPath` field instead of `tags`. */
function resolveAccountName(acct: Record<string, unknown>, tagKey: string | undefined): string | undefined {
  if (tagKey === '__ouPath__') {
    const ouPath = acct['ouPath'];
    if (typeof ouPath === 'string' && ouPath.length > 0) return ouPath;
  } else if (tagKey !== undefined && tagKey.length > 0 && isStringRecord(acct['tags'])) {
    const tagVal = acct['tags'][tagKey];
    if (typeof tagVal === 'string' && tagVal.length > 0) return tagVal;
  }
  const name = acct['name'];
  if (typeof name === 'string' && name.length > 0) return name;
  return undefined;
}

export async function loadOrgAccountsMap(stateDir: string, tagKey?: string): Promise<Map<string, string>> {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const map = new Map<string, string>();
  try {
    const raw = await fs.readFile(path.join(stateDir, 'org-accounts.json'), 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (!isStringRecord(parsed) || !Array.isArray(parsed['accounts'])) return map;
    for (const acct of parsed['accounts']) {
      if (!isStringRecord(acct)) continue;
      const id = acct['id'];
      if (typeof id !== 'string' || id.length === 0) continue;
      const resolved = resolveAccountName(acct, tagKey);
      if (resolved !== undefined) map.set(id, resolved);
    }
  } catch { /* no org sync */ }
  return map;
}

export async function prefsPath(stateDir: string, name: string): Promise<string> {
  const path = await import('node:path');
  return path.join(stateDir, `${name}.json`);
}

// `isCredentialError` now lives in @costgoblin/core (next to the S3 client that
// throws these errors) so the auto-sync scheduler can share it. Re-exported here
// for the handlers that already import it from this module.
export { isCredentialError };

/** Rewrite a raw sync/listing failure into a message the UI can act on.
 *
 *  Both provider arms produce a message ending in a `Run: <command>` clause —
 *  `error-boundary.tsx` splits on that literal separator to render the
 *  command — and each carries a provider-identifying marker the toolbar
 *  sniffs to decide which sign-in button to offer (`AWS credentials` /
 *  `GCP credentials`). Neither wording may drift without updating those
 *  sniffs.
 *
 *  Anything that isn't a credential or session failure is returned unchanged:
 *  an IAM permission error must not be dressed up as "log in again". */
export function toUserFriendlyError(err: unknown, auth: ProviderAuth): Error {
  if (auth.kind === 'gcp') return gcpUserFriendlyError(err, auth);
  // A folder on this computer: nothing to sign in to, so the failure (a
  // missing folder, a file that can't be read) is already the message.
  if (auth.kind === 'focus-folder') return err instanceof Error ? err : new Error(String(err));
  return awsUserFriendlyError(err, auth.profile);
}

/** The GCP arm of `toUserFriendlyError`. */
function gcpUserFriendlyError(err: unknown, auth: Extract<ProviderAuth, { kind: 'gcp' }>): Error {
  // First: gcloud wraps an unreachable token endpoint in "Please run:
  // gcloud auth login", and a dropped connection is no sign-in problem.
  if (isGcpNetworkError(err)) {
    return new Error('Couldn\'t reach Google Cloud — this machine has no network route to googleapis.com. Check your connection or VPN, then retry.');
  }
  // BEFORE the ADC check, whose markers this shares. A GCP sync spans two
  // credential stores — the listing SDK reads ADC, `gcloud storage rsync`
  // runs as gcloud's active account — and only re-running the matching one
  // helps. Observed live: with a work account active in gcloud but personal
  // ADC, listing succeeded and the download failed, and the ADC advice would
  // have looped forever.
  if (isGcloudCliAccountError(err)) {
    return new Error(`The gcloud CLI is signed in as a different account than CostGoblin's credentials, or its session expired. Run: ${GCLOUD_CLI_LOGIN_COMMAND}`);
  }
  // An impersonation the IAM side refuses is a missing grant or a wrong
  // reader; the text carries no sign-in marker, since signing in would loop.
  if (isGcpImpersonationError(err) && err instanceof Error) {
    return new Error(describeGcpImpersonationFailure(auth.impersonateServiceAccount, err.message));
  }
  if (isGcpCredentialError(err)) {
    return new Error(`GCP credentials are missing or expired. Run: ${GCLOUD_ADC_LOGIN_COMMAND}`);
  }
  if (isGcloudDownloadFailure(err)) {
    return new Error(`Download from Cloud Storage failed — your GCP session may have expired. Run: ${GCLOUD_ADC_LOGIN_COMMAND} and retry. If it persists, check your network/VPN connection.`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

/** The AWS arm of `toUserFriendlyError`. */
function awsUserFriendlyError(err: unknown, profile: string): Error {
  if (isCredentialError(err)) {
    return new Error(`AWS credentials expired for profile "${profile}". Run: aws sso login --profile ${profile}`);
  }
  if (isS3SyncDownloadFailure(err)) {
    return new Error(`Download from S3 failed — your AWS session may have expired. Run: aws sso login --profile ${profile} and retry. If it persists, check your network/VPN connection.`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

/** Whether an error from either provider is an authentication failure the
 *  user must act on — expired credentials, a GCP reader the user may not
 *  impersonate, or a GCP key file that cannot be used. Gates whether a listing
 *  failure is surfaced rather than replaced by the local-only inventory or
 *  skipped by the scheduler; it does NOT decide which remedy is offered
 *  (`toUserFriendlyError` does). */
export function isAnyCredentialError(err: unknown): boolean {
  return isCredentialError(err) || isGcpCredentialError(err) || isGcpImpersonationError(err) || isGcpKeyFileError(err);
}
