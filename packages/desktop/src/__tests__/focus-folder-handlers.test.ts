import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseProviderName, syncFocusFolderPeriods } from '@costgoblin/core';
import { registerAutoSyncHandlers } from '../main/handlers/auto-sync.js';
import { registerQueryHandlers } from '../main/handlers/query.js';
import { registerSetupHandlers } from '../main/handlers/setup.js';
import { registerSyncHandlers } from '../main/handlers/sync.js';
import { at, configYaml, createHarness, focusProviderYaml, list, num, str, type Harness } from './helpers/ipc-harness.js';

/** A `focus` provider through the main process: the wizard's folder check,
 *  the inventory, a sync and a dashboard query, with the query engine (an
 *  in-process DuckDB here) answering which periods each file holds and the
 *  sync run by core's own code where the worker would run it. The folder
 *  holds the committed Azure-shaped FOCUS 1.2 sample: one month, May 2026,
 *  billed in EUR. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);

const AZURE_CSV = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'core', 'src', '__fixtures__', 'focus-1-2', 'samples', 'azure.csv');
const PROVIDER = 'azure-main';
const MAY = { start: '2026-05-01', end: '2026-05-31' };
const AFTER_MAY_MS = Date.parse('2026-06-10T12:00:00Z');

const harnesses: Harness[] = [];
const folders: string[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

/** A folder laid out as Cost Management writes an export. */
async function azureFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'cg-focus-export-'));
  folders.push(folder);
  const run = join(folder, 'focus-export', '20260501-20260531', 'run-1');
  await mkdir(run, { recursive: true });
  await copyFile(AZURE_CSV, join(run, 'part_0_0001.csv'));
  return folder;
}

async function focusApp(folder: string): Promise<Harness> {
  const h = await createHarness({ config: 'single', data: 'none', now: () => AFTER_MAY_MS });
  await writeFile(h.ws.configPath, configYaml(focusProviderYaml(PROVIDER, folder)));
  registerSetupHandlers(h.app);
  registerSyncHandlers(h.app);
  registerAutoSyncHandlers(h.app);
  registerQueryHandlers(h.app);
  // The worker's half of a sync: core's own code, with a DuckDB of its own.
  h.sync.syncPeriods.mockImplementation(options => syncFocusFolderPeriods({
    folder: options.bucketPath,
    providerName: parseProviderName(options.providerName),
    dataDir: options.dataDir,
    files: options.files,
  }));
  harnesses.push(h);
  return h;
}

describe('setup:check-focus-folder', () => {
  it('says what a folder holds before anything is saved', async () => {
    const folder = await azureFolder();
    await writeFile(join(folder, 'notes.csv'), 'date,what\n2026-05-01,hello\n');
    const h = await focusApp(folder);

    expect(await h.ipc.invoke('setup:check-focus-folder', folder)).toEqual({
      ok: true,
      fileCount: 2,
      periods: [{ period: '2026-05', rows: 116 }],
      currencies: ['EUR'],
      issues: ['notes.csv is left out: it has no ChargePeriodStart column, so it is not a FOCUS cost and usage file.'],
    });
    // The check keeps nothing: the provider does not exist yet.
    await expect(readdir(join(h.ws.dataDir, PROVIDER))).rejects.toThrow(/ENOENT/);
  });

  it('answers a folder that cannot be used instead of rejecting', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'cg-focus-empty-'));
    folders.push(empty);
    const h = await focusApp(empty);

    expect(await h.ipc.invoke('setup:check-focus-folder', empty)).toEqual({
      ok: false, error: 'This folder holds no .parquet, .csv or .csv.gz file.', issues: [],
    });
    await writeFile(join(empty, 'notes.csv'), 'date,what\n2026-05-01,hello\n');
    expect(await h.ipc.invoke('setup:check-focus-folder', empty)).toEqual({
      ok: false,
      error: 'None of the files in this folder is a FOCUS cost and usage file.',
      issues: ['notes.csv is left out: it has no ChargePeriodStart column, so it is not a FOCUS cost and usage file.'],
    });
    expect(await h.ipc.invoke('setup:check-focus-folder', join(empty, 'gone'))).toEqual({
      ok: false,
      error: `The folder ${join(empty, 'gone')} does not exist. If it is on an external or network drive, connect it and try again.`,
      issues: [],
    });
    for (const notAPath of ['exports/azure', '', 7, null]) {
      expect(await h.ipc.invoke('setup:check-focus-folder', notAPath)).toEqual({
        ok: false,
        error: 'Enter an absolute path to a folder on this computer, such as /Users/me/exports/azure or C:\\exports\\azure.',
        issues: [],
      });
    }
  });
});

describe('a focus provider in the app', () => {
  it('lists its folder by billing period, syncs it, and answers dashboard queries from it', async () => {
    const folder = await azureFolder();
    const h = await focusApp(folder);

    const before = await h.ipc.invoke('data:inventory', 'daily', PROVIDER);
    expect(at(before, 'provider')).toBe(PROVIDER);
    expect(list(at(before, 'periods')).map(p => [at(p, 'period'), at(p, 'localStatus'), list(at(p, 'files')).length])).toEqual([['2026-05', 'missing', 1]]);
    expect(at(before, 'periods', 0, 'files', 0, 'key')).toBe('billing_period=2026-05/focus-export%2F20260501-20260531%2Frun-1%2Fpart_0_0001.csv');

    const result = await h.ipc.invoke('data:sync-periods', list(at(before, 'periods', 0, 'files')), `${PROVIDER}:daily`);
    expect(result).toEqual({ filesDownloaded: 1, rowsProcessed: 116 });
    // The worker is handed the folder and an auth that carries no credential.
    expect(h.sync.syncPeriods.mock.calls[0]?.[0]).toMatchObject({ bucketPath: folder, auth: { kind: 'focus-folder' }, providerName: PROVIDER, tier: 'daily' });
    expect(await h.ipc.invoke('sync:status', `${PROVIDER}:daily`)).toMatchObject({ status: 'completed', filesDownloaded: 1 });

    const after = await h.ipc.invoke('data:inventory', 'daily', PROVIDER);
    expect(list(at(after, 'periods')).map(p => [at(p, 'period'), at(p, 'localStatus')])).toEqual([['2026-05', 'repartitioned']]);
    expect(at(after, 'local', 'periods')).toEqual(['2026-05']);

    const byService = await h.ipc.invoke('query:costs', { groupBy: 'service', dateRange: MAY, filters: {} });
    expect(list(at(byService, 'rows')).map(r => str(at(r, 'entity')))).toContain('Azure Cosmos DB');
    expect(num(at(byService, 'totalCost'))).toBeGreaterThan(0);
    // A subscription is the account, under the name the export gives it.
    const byAccount = await h.ipc.invoke('query:costs', { groupBy: 'account', dateRange: MAY, filters: {} });
    expect(list(at(byAccount, 'rows')).map(r => str(at(r, 'entity'))).sort((a, b) => a.localeCompare(b)))
      .toEqual(['Data Analytics', 'Development Sandbox', 'Payments Production', 'Platform Production']);
    expect(num(at(byAccount, 'totalCost'))).toBeCloseTo(num(at(byService, 'totalCost')), 4);
  });

  it('has a daily tier only', async () => {
    const h = await focusApp(await azureFolder());
    await expect(h.ipc.invoke('data:inventory', 'hourly', PROVIDER))
      .rejects.toThrow(`Provider "${PROVIDER}" is a folder of FOCUS files, which has a daily tier only`);
  });

  it('reports a folder that is gone before any sync as it is, on an inventory that still renders', async () => {
    const folder = await azureFolder();
    const h = await focusApp(folder);
    await rm(folder, { recursive: true });
    // Not a rejection: the tier panel, and with it Configure, must stay in
    // reach to point the provider somewhere else. No sign-in advice either.
    const inventory = await h.ipc.invoke('data:inventory', 'daily', PROVIDER);
    expect(at(inventory, 'periods')).toEqual([]);
    expect(at(inventory, 'remoteError')).toBe(`The folder ${folder} does not exist. If it is on an external or network drive, connect it and try again.`);
  });

  it('lists what was synced when the folder goes missing afterwards, and says why that is all', async () => {
    // "credentials" in the path: the sign-in classifiers match on message
    // text, and a folder's failure names the folder.
    const parent = await mkdtemp(join(tmpdir(), 'cg-focus-credentials-'));
    folders.push(parent);
    const folder = join(parent, 'export');
    await mkdir(folder);
    await copyFile(AZURE_CSV, join(folder, 'part_0_0001.csv'));
    const h = await focusApp(folder);
    const before = await h.ipc.invoke('data:inventory', 'daily', PROVIDER);
    await h.ipc.invoke('data:sync-periods', list(at(before, 'periods', 0, 'files')), `${PROVIDER}:daily`);
    await rm(folder, { recursive: true });

    const after = await h.ipc.invoke('data:inventory', 'daily', PROVIDER);
    expect(at(after, 'local', 'periods')).toEqual(['2026-05']);
    expect(list(at(after, 'periods')).map(p => [at(p, 'period'), at(p, 'localStatus')])).toEqual([['2026-05', 'repartitioned']]);
    expect(at(after, 'remoteError')).toBe(`The folder ${folder} does not exist. If it is on an external or network drive, connect it and try again.`);
  });
});
