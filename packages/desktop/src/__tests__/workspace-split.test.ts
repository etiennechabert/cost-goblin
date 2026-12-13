import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { asProviderName, loadConfig, parseWorkspaceName, validateConfig } from '@costgoblin/core';
import { replaceFile } from '../main/atomic-file.js';
import { createWorkspaceDirs, workspacePaths } from '../main/workspace-env.js';
import {
  configWithOnlyProvider,
  dimensionsForProviderType,
  freeWorkspaceName,
  planWorkspaceSplit,
  splitWorkspace,
} from '../main/workspace-split.js';
import { at, FIXTURE_MULTI_CONFIG_DIR, list, seedMixedWorkspaceConfig } from './helpers/ipc-harness.js';

/** "Split this workspace" without Electron: the plan, the YAML transforms,
 *  and the files it writes for a mixed AWS + GCP workspace built from the
 *  config-multi fixture. The data move it queues is resolveWorkspaceEnv's
 *  (workspace-env.test.ts); the handler and the totals after the move are in
 *  workspaces-handlers.test.ts. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);
// The real replace, which one case makes fail.
vi.mock('../main/atomic-file.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../main/atomic-file.js')>();
  return { ...actual, replaceFile: vi.fn(actual.replaceFile) };
});

const DEFAULT = parseWorkspaceName('default');
const aws = { name: asProviderName('aws-main'), type: 'aws' as const };
const gcp = { name: asProviderName('gcp-main'), type: 'gcp' as const };

let root = '';
let workspacesRoot = '';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cg-split-'));
  workspacesRoot = join(root, 'workspaces');
});

afterEach(async () => {
  vi.mocked(replaceFile).mockReset();
  await rm(root, { recursive: true, force: true });
});

const ORG = (id: string): string => JSON.stringify({
  orgId: `o-${id}`,
  syncedAt: '2026-02-20T00:00:00Z',
  accounts: [{ id, name: `Account ${id}`, email: 'a@example.com', status: 'ACTIVE', joinedTimestamp: '2020-01-01T00:00:00Z', ouPath: '/Root', tags: { team: 'core' } }],
});

/** The active workspace: config-multi's two files, the baseline fixture's
 *  other config files, a budgets.yaml, and an org sidecar per provider. */
async function mixedWorkspace(): Promise<ReturnType<typeof workspacePaths>> {
  await createWorkspaceDirs(workspacesRoot, DEFAULT);
  const paths = workspacePaths(workspacesRoot, DEFAULT);
  await seedMixedWorkspaceConfig(paths.configBase);
  await writeFile(join(paths.configBase, 'budgets.yaml'), 'budgets: []\n');
  await writeFile(join(paths.stateDir, 'org-accounts.aws-main.json'), ORG('111111111111'));
  await writeFile(join(paths.stateDir, 'org-accounts.gcp-main.json'), ORG('gcp-project-1'));
  await writeFile(join(paths.stateDir, 'region-names.json'), '{"regions":{}}');
  await writeFile(join(paths.stateDir, 'baselines.json'), '[]');
  return paths;
}

function split(paths: ReturnType<typeof workspacePaths>): ReturnType<typeof splitWorkspace> {
  return splitWorkspace({
    workspacesRoot,
    active: DEFAULT,
    paths: {
      configPath: join(paths.configBase, 'costgoblin.yaml'),
      dimensionsPath: join(paths.configBase, 'dimensions.yaml'),
      orgTreePath: join(paths.configBase, 'org-tree.yaml'),
      viewsPath: join(paths.configBase, 'views.yaml'),
      costScopePath: join(paths.configBase, 'cost-scope.yaml'),
    },
    stateDir: paths.stateDir,
  });
}

describe('planWorkspaceSplit', () => {
  it('keeps the first provider and gives each other one a workspace named after it', () => {
    const third = { name: asProviderName('aws-payer-b'), type: 'aws' as const };
    expect(planWorkspaceSplit([aws, gcp, third], ['default'])).toEqual({
      keep: aws.name,
      moves: [
        { provider: gcp.name, type: 'gcp', workspace: 'gcp-main' },
        { provider: third.name, type: 'aws', workspace: 'aws-payer-b' },
      ],
    });
  });

  it('refuses a workspace with one source or none', () => {
    expect(() => planWorkspaceSplit([aws], [])).toThrow('nothing to split');
    expect(() => planWorkspaceSplit([], [])).toThrow('nothing to split');
  });

  it('suffixes a name another workspace has, in any casing, and keeps the result a valid name', () => {
    expect(planWorkspaceSplit([aws, gcp], ['GCP-Main', 'gcp-main-2']).moves[0]?.workspace).toBe('gcp-main-3');
    const long = 'a'.repeat(64);
    const name = freeWorkspaceName(long, new Set([long]));
    expect(name).toBe(`${'a'.repeat(62)}-2`);
  });
});

describe('configWithOnlyProvider', () => {
  it('lists the one provider and keeps every other key as written', () => {
    const raw = { providers: [{ name: 'aws-main', type: 'aws', credentialsProfile: 'p', sync: { daily: { bucket: 's3://bucket-a/d/', retentionDays: 30 }, intervalMinutes: 60 } }, { name: 'gcp-main', type: 'gcp', sync: { daily: { bucket: 'gs://bucket-g/d/', retentionDays: 30 }, intervalMinutes: 60 } }], defaults: { periodDays: 30, costMetric: 'effective', lagDays: 3 }, extra: 'kept' };
    const result = configWithOnlyProvider(raw, 'gcp-main');
    expect(result).toEqual({ providers: [raw.providers[1]], defaults: { periodDays: 30, costMetric: 'effective', lagDays: 3 }, extra: 'kept' });
    expect(() => configWithOnlyProvider(raw, 'ghost')).toThrow('Unknown provider "ghost"');
  });
});

describe('dimensionsForProviderType', () => {
  it('drops the built-ins the source type cannot fill and nothing else', () => {
    const raw = { builtIn: [{ name: 'service' }, { name: 'service_category' }, { name: 'operation' }, 'odd'], tags: [{ tagName: 'team' }] };
    expect(dimensionsForProviderType(raw, 'gcp')).toEqual({ builtIn: [{ name: 'service' }, 'odd'], tags: [{ tagName: 'team' }] });
    expect(dimensionsForProviderType(raw, 'aws')).toEqual(raw);
    expect(dimensionsForProviderType('not an object', 'gcp')).toBe('not an object');
    expect(dimensionsForProviderType({ builtIn: 'nope' }, 'gcp')).toEqual({ builtIn: 'nope' });
  });
});

describe('splitWorkspace', () => {
  it('writes a single-source workspace per moved provider and narrows the one being split', async () => {
    const paths = await mixedWorkspace();
    const result = await split(paths);

    expect(result.keep).toBe('aws-main');
    expect(result.pendingMoves).toEqual([{ provider: 'gcp-main', fromWorkspace: 'default', toWorkspace: 'gcp-main' }]);
    expect((await readdir(workspacesRoot)).sort()).toEqual(['default', 'gcp-main']);

    // The split workspace keeps its first provider, and loads.
    const kept = await loadConfig(join(paths.configBase, 'costgoblin.yaml'));
    expect(kept.providers.map(p => String(p.name))).toEqual(['aws-main']);
    expect(kept.defaults).toEqual(validateConfig(parse(await readFile(join(FIXTURE_MULTI_CONFIG_DIR, 'costgoblin.yaml'), 'utf-8'))).defaults);

    const target = workspacePaths(workspacesRoot, parseWorkspaceName('gcp-main'));
    const moved = await loadConfig(join(target.configBase, 'costgoblin.yaml'));
    expect(moved.providers.map(p => [String(p.name), p.type])).toEqual([['gcp-main', 'gcp']]);
    expect((await readdir(target.configBase)).sort()).toEqual(['budgets.yaml', 'cost-scope.yaml', 'costgoblin.yaml', 'dimensions.yaml', 'org-tree.yaml', 'views.yaml']);
    for (const file of ['views.yaml', 'cost-scope.yaml', 'org-tree.yaml', 'budgets.yaml']) {
      expect(await readFile(join(target.configBase, file), 'utf-8')).toBe(await readFile(join(paths.configBase, file), 'utf-8'));
    }
    const dims: unknown = parse(await readFile(join(target.configBase, 'dimensions.yaml'), 'utf-8'));
    expect(list(at(dims, 'builtIn')).map(d => at(d, 'name'))).toEqual(['account', 'region', 'service', 'charge_category', 'pricing_category', 'resource_id']);
    // The split workspace's dimensions are its own to keep: the load drops
    // what its one source can't fill.
    expect(await readFile(join(paths.configBase, 'dimensions.yaml'), 'utf-8')).toBe(await readFile(join(FIXTURE_MULTI_CONFIG_DIR, 'dimensions.yaml'), 'utf-8'));
  });

  it('moves the org lookups with their provider and leaves baselines in the workspace being split', async () => {
    const paths = await mixedWorkspace();
    await split(paths);
    const target = workspacePaths(workspacesRoot, parseWorkspaceName('gcp-main'));

    expect((await readdir(target.stateDir)).sort()).toEqual(['org-account-tags.json', 'org-accounts.gcp-main.json', 'org-accounts.json', 'region-names.json']);
    const movedOrg: unknown = JSON.parse(await readFile(join(target.stateDir, 'org-accounts.json'), 'utf-8'));
    expect(list(at(movedOrg, 'accounts')).map(a => at(a, 'id'))).toEqual(['gcp-project-1']);
    expect(JSON.parse(await readFile(join(target.stateDir, 'org-account-tags.json'), 'utf-8'))).toEqual([{ id: 'gcp-project-1', tags: { team: 'core' }, ouPath: '/Root' }]);

    expect((await readdir(paths.stateDir)).sort()).toEqual(['baselines.json', 'org-account-tags.json', 'org-accounts.aws-main.json', 'org-accounts.json', 'region-names.json']);
    const keptOrg: unknown = JSON.parse(await readFile(join(paths.stateDir, 'org-accounts.json'), 'utf-8'));
    expect(list(at(keptOrg, 'accounts')).map(a => at(a, 'id'))).toEqual(['111111111111']);
  });

  it('drops the merged lookups of the split workspace when only moved providers had synced their org', async () => {
    const paths = await mixedWorkspace();
    await rm(join(paths.stateDir, 'org-accounts.aws-main.json'));
    await writeFile(join(paths.stateDir, 'org-accounts.json'), '{}');
    await writeFile(join(paths.stateDir, 'org-account-tags.json'), '[]');
    await split(paths);
    expect((await readdir(paths.stateDir)).sort()).toEqual(['baselines.json', 'region-names.json']);
  });

  it('names the new workspace past one that exists, and refuses a workspace with one source', async () => {
    const paths = await mixedWorkspace();
    await createWorkspaceDirs(workspacesRoot, parseWorkspaceName('gcp-main'));
    const result = await split(paths);
    expect(result.moves.map(m => m.workspace)).toEqual(['gcp-main-2']);
    // gcp-main, which was already there, is untouched.
    expect(await readdir(workspacePaths(workspacesRoot, parseWorkspaceName('gcp-main')).configBase)).toEqual([]);
    await expect(split(paths)).rejects.toThrow('nothing to split');
  });

  it('removes the workspaces it made and leaves the config alone when writing one fails', async () => {
    const paths = await mixedWorkspace();
    // A directory where the dimensions file is expected fails the read.
    await rm(join(paths.configBase, 'dimensions.yaml'));
    await createWorkspaceDirs(join(paths.configBase, 'dimensions.yaml'), parseWorkspaceName('x'));
    const before = await readFile(join(paths.configBase, 'costgoblin.yaml'), 'utf-8');
    await expect(split(paths)).rejects.toThrow();
    expect(await readdir(workspacesRoot)).toEqual(['default']);
    expect(await readFile(join(paths.configBase, 'costgoblin.yaml'), 'utf-8')).toBe(before);
  });

  it('removes the workspaces it made and keeps the config whole when rewriting it fails', async () => {
    const paths = await mixedWorkspace();
    const configPath = join(paths.configBase, 'costgoblin.yaml');
    const before = await readFile(configPath, 'utf-8');
    // The last write of a split, once the new workspace is made.
    vi.mocked(replaceFile).mockRejectedValueOnce(new Error('ENOSPC: no space left on device'));
    await expect(split(paths)).rejects.toThrow('ENOSPC');
    expect(await readdir(workspacesRoot)).toEqual(['default']);
    expect(await readFile(configPath, 'utf-8')).toBe(before);
  });

  it('never splits a config the app could not load', async () => {
    const paths = await mixedWorkspace();
    await writeFile(join(paths.configBase, 'costgoblin.yaml'), 'providers:\n  - name: x\n');
    await expect(split(paths)).rejects.toThrow();
    await writeFile(join(paths.configBase, 'costgoblin.yaml'), '- a list\n');
    await expect(split(paths)).rejects.toThrow('not a YAML object');
    expect(await readdir(workspacesRoot)).toEqual(['default']);
  });
});
