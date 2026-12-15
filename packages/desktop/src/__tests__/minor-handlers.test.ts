import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { SEED_VIEWS_CONFIG } from '@costgoblin/core';
import { registerBaselinesHandlers } from '@costgoblin/plugins/baselines/main';
import { registerMcpHandlers } from '../main/handlers/mcp-handler.js';
import { registerRollupHandlers } from '../main/handlers/rollup.js';
import { registerFindingsHandlers } from '@costgoblin/plugins/findings/main';
import { POST_SETUP_FLAG } from '../main/handlers/setup.js';
import { registerSyncLogHandlers } from '../main/handlers/sync-log.js';
import { registerTelemetryHandlers } from '../main/handlers/telemetry.js';
import { registerUpdateHandlers } from '../main/handlers/update.js';
import { registerViewsHandlers } from '@costgoblin/plugins/dashboards/main';
import { regenerateMcpToken, startMcpServer } from '../main/mcp.js';
import { clearSyncLog } from '../main/sync-log.js';
import { app as electronApp, newIpcScope, openFakeWindow, resetElectronFakes, shell } from './helpers/electron-fake.js';
import { at, createHarness, list, type Harness, type HarnessOptions } from './helpers/ipc-harness.js';

/** The small handler modules: rollup status / stats, savings and telemetry
 *  preferences, views seeding / save / reset, the update + relaunch channels,
 *  baselines option defaults, the MCP token, and the sync-log relay — each
 *  with its main→renderer broadcast where it has one. */

const updates = vi.hoisted(() => {
  const listeners: ((status: unknown) => void)[] = [];
  return { listeners };
});

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);
vi.mock('../main/update-manager.js', () => ({
  checkForUpdates: vi.fn(() => Promise.resolve()),
  downloadUpdate: vi.fn(() => Promise.resolve()),
  getStatusSnapshot: vi.fn(() => ({ status: { state: 'idle' } })),
  quitAndInstall: vi.fn(),
  onStatusChanged: vi.fn((listener: (status: unknown) => void) => { updates.listeners.push(listener); }),
}));
vi.mock('../main/mcp.js', () => ({
  startMcpServer: vi.fn(() => Promise.resolve()),
  stopMcpServer: vi.fn(() => Promise.resolve()),
  isMcpServerRunning: vi.fn(() => false),
  getMcpToken: vi.fn(() => 'token-1'),
  regenerateMcpToken: vi.fn(() => Promise.resolve('token-2')),
}));

const harnesses: Harness[] = [];

beforeEach(() => {
  resetElectronFakes();
  updates.listeners.length = 0;
});

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
});

async function harness(options: HarnessOptions = { config: 'single' }): Promise<Harness> {
  const h = await createHarness(options);
  harnesses.push(h);
  return h;
}

describe('rollup channels', () => {
  it('reports status, broadcasts transitions, and has no stats before a build', async () => {
    const h = await harness();
    const win = openFakeWindow();
    registerRollupHandlers(h.app);
    // Subscribing replays the current state to the renderer immediately.
    expect(win.webContents.send).toHaveBeenCalledWith('rollup:status-changed', { state: 'idle' });
    expect(await h.ipc.invoke('rollup:get-status')).toEqual({ state: 'idle' });
    expect(await h.ipc.invoke('rollup:get-stats')).toBeNull();
  });

  it('adds the raw daily size to the built rollup\'s stats', async () => {
    const h = await harness({ config: 'single', data: 'synthetic', rollupBuilds: true });
    registerRollupHandlers(h.app);
    h.app.warmupBase();
    await h.app.awaitWarmup(10_000);
    await vi.waitFor(() => { expect(h.app.rollupStore.getStatus().state).toBe('ready'); }, { timeout: 15_000 });
    const stats = await h.ipc.invoke('rollup:get-stats');
    expect(at(stats, 'months')).toBe(2);
    expect(Number(at(stats, 'rollupRows'))).toBeGreaterThan(0);
    expect(Number(at(stats, 'rawBytes'))).toBeGreaterThan(0);

    // The raw size is best-effort: no provider → 0, stats still served.
    h.app.state.config = { ...(await h.app.getConfig()), providers: [] };
    expect(at(await h.ipc.invoke('rollup:get-stats'), 'rawBytes')).toBe(0);
  });
});

describe('savings preferences', () => {
  const HIGHEST = { term: null, paymentOption: null };

  it('defaults to nothing hidden and the highest-savings commitment, and round-trips a save', async () => {
    const h = await harness();
    registerFindingsHandlers(h.app);
    expect(await h.ipc.invoke('savings:get-preferences')).toEqual({ hiddenActionTypes: [], preferredCommitment: HIGHEST });
    await h.ipc.invoke('savings:save-preferences', { hiddenActionTypes: ['Delete', 'Upgrade'] });
    expect(await h.ipc.invoke('savings:get-preferences')).toEqual({ hiddenActionTypes: ['Delete', 'Upgrade'], preferredCommitment: HIGHEST });
  });

  it('merges each save into the file, so saving one field keeps the other', async () => {
    const h = await harness();
    registerFindingsHandlers(h.app);
    await h.ipc.invoke('savings:save-preferences', { hiddenActionTypes: ['Delete'] });
    await h.ipc.invoke('savings:save-preferences', { preferredCommitment: { term: 'OneYear', paymentOption: 'NoUpfront' } });
    expect(await h.ipc.invoke('savings:get-preferences')).toEqual({
      hiddenActionTypes: ['Delete'],
      preferredCommitment: { term: 'OneYear', paymentOption: 'NoUpfront' },
    });
    await h.ipc.invoke('savings:save-preferences', { hiddenActionTypes: [] });
    expect(await h.ipc.invoke('savings:get-preferences')).toEqual({
      hiddenActionTypes: [],
      preferredCommitment: { term: 'OneYear', paymentOption: 'NoUpfront' },
    });
  });

  it('writes only the valid fields of a save payload', async () => {
    const h = await harness();
    registerFindingsHandlers(h.app);
    await h.ipc.invoke('savings:save-preferences', { hiddenActionTypes: ['Delete'] });
    await h.ipc.invoke('savings:save-preferences', {
      hiddenActionTypes: 'Delete',
      preferredCommitment: { term: 'FiveYears', paymentOption: 'AllUpfront' },
      injected: true,
    });
    const saved: unknown = JSON.parse(await readFile(join(h.ws.stateDir, 'savings-preferences.json'), 'utf-8'));
    expect(saved).toEqual({ hiddenActionTypes: ['Delete'], preferredCommitment: { term: null, paymentOption: 'AllUpfront' } });
    await h.ipc.invoke('savings:save-preferences', 'not an object');
    expect(JSON.parse(await readFile(join(h.ws.stateDir, 'savings-preferences.json'), 'utf-8'))).toEqual(saved);
  });

  it('rejects a preferences file that is there but cannot be read, rather than reporting defaults', async () => {
    const h = await harness();
    registerFindingsHandlers(h.app);
    // A directory where the file should be: EISDIR, like EACCES, is not "absent".
    await mkdir(join(h.ws.stateDir, 'savings-preferences.json'));
    await expect(h.ipc.invoke('savings:get-preferences')).rejects.toThrow(/EISDIR/);
  });

  it('ignores a malformed saved list and an unknown commitment term', async () => {
    const h = await harness();
    registerFindingsHandlers(h.app);
    await writeFile(join(h.ws.stateDir, 'savings-preferences.json'), JSON.stringify({
      hiddenActionTypes: ['Delete', 3],
      preferredCommitment: { term: 'ThreeYears', paymentOption: 'Monthly' },
    }));
    expect(await h.ipc.invoke('savings:get-preferences')).toEqual({
      hiddenActionTypes: [],
      preferredCommitment: { term: 'ThreeYears', paymentOption: null },
    });
    await writeFile(join(h.ws.stateDir, 'savings-preferences.json'), '{not json');
    expect(await h.ipc.invoke('savings:get-preferences')).toEqual({ hiddenActionTypes: [], preferredCommitment: HIGHEST });
  });
});

describe('views channels', () => {
  it('seeds the default views when the file is missing', async () => {
    const h = await harness();
    registerViewsHandlers(h.app);
    await rm(h.ws.viewsPath);
    expect(await h.ipc.invoke('views:get-config')).toEqual(SEED_VIEWS_CONFIG);
    expect(await readFile(h.ws.viewsPath, 'utf-8')).toMatch(/\S/);
    expect(await h.ipc.invoke('views:get-config')).not.toBe(SEED_VIEWS_CONFIG);
  });

  it('leaves a views.yaml that fails to load as it is and reports why', async () => {
    const h = await harness();
    registerViewsHandlers(h.app);
    const original = await readFile(h.ws.viewsPath, 'utf-8');
    const broken = original.replace(/size: \w+/, 'size: jumbo');
    expect(broken).not.toBe(original);
    await writeFile(h.ws.viewsPath, broken);

    await expect(h.ipc.invoke('views:get-config')).rejects.toThrow(/size must be one of: small, medium, large, full \(got jumbo\)/);

    expect(await readFile(h.ws.viewsPath, 'utf-8')).toBe(broken);
  });

  it('validates and saves a views config, and resets to the defaults', async () => {
    const h = await harness();
    registerViewsHandlers(h.app);
    const current = await h.app.getViews();
    const first = current.views[0];
    if (first === undefined) throw new Error('fixture has a view');
    await h.ipc.invoke('views:save-config', { ...current, views: [{ ...first, name: 'Renamed overview' }] });
    expect(JSON.stringify(parse(await readFile(h.ws.viewsPath, 'utf-8')))).toContain('Renamed overview');
    expect(h.app.state.views).toBeNull();
    await expect(h.ipc.invoke('views:save-config', { views: 'nope' })).rejects.toThrow('views must be an array');

    expect(await h.ipc.invoke('views:reset-defaults')).toEqual(SEED_VIEWS_CONFIG);
    expect(JSON.stringify(parse(await readFile(h.ws.viewsPath, 'utf-8')))).not.toContain('Renamed overview');
    await h.ipc.invoke('views:reveal-folder');
    expect(shell.showItemInFolder).toHaveBeenCalledWith(h.ws.viewsPath);
  });
});

describe('telemetry preferences', () => {
  it('defaults to everything off, and persists a normalized choice next to other prefs', async () => {
    const h = await harness();
    registerTelemetryHandlers(h.app);
    const off = await h.ipc.invoke('telemetry:get-preferences');
    expect(off).toMatchObject({ errorReports: false, performance: false });
    const prefsFile = join(h.ws.stateDir, 'ui-preferences.json');
    await writeFile(prefsFile, JSON.stringify({ theme: 'light' }));
    await h.ipc.invoke('telemetry:set-preferences', { errorReports: true, nativeCrashReports: 'yes', performance: false, analytics: true });
    const saved: unknown = JSON.parse(await readFile(prefsFile, 'utf-8'));
    expect(at(saved, 'theme')).toBe('light');
    expect(at(saved, 'telemetry', 'errorReports')).toBe(true);
    expect(at(saved, 'telemetry', 'nativeCrashReports')).toBe(false);
    expect(await h.ipc.invoke('telemetry:get-preferences')).toMatchObject({ errorReports: true });
    expect(at(await h.ipc.invoke('telemetry:get-status'), 'active')).toBe(false);
    expect(await h.ipc.invoke('telemetry:get-outbox')).toEqual([]);
  });
});

describe('update and relaunch channels', () => {
  it('relaunches with the post-setup flag only when asked, dropping a stale one', async () => {
    const h = await harness();
    const ipc = newIpcScope();
    registerUpdateHandlers(h.ws.stateDir);
    process.argv.push(POST_SETUP_FLAG);
    try {
      await ipc.invoke('app:relaunch', false);
      expect(electronApp.relaunch).toHaveBeenLastCalledWith({ args: expect.not.arrayContaining([POST_SETUP_FLAG]) });
      await ipc.invoke('app:relaunch', true);
      const args = electronApp.relaunch.mock.calls.at(-1)?.[0]?.args ?? [];
      expect(args.filter(a => a === POST_SETUP_FLAG)).toHaveLength(1);
    } finally {
      process.argv.splice(process.argv.indexOf(POST_SETUP_FLAG), 1);
    }
    expect(electronApp.quit).toHaveBeenCalledTimes(2);
    expect(await ipc.invoke('update:get-app-version')).toBe('9.9.9-test');
    expect(await ipc.invoke('update:get-status')).toEqual({ status: { state: 'idle' } });
  });

  it('relays update status to every open window, and stores the startup-check preference', async () => {
    const h = await harness();
    const ipc = newIpcScope();
    registerUpdateHandlers(h.ws.stateDir);
    const a = openFakeWindow();
    const b = openFakeWindow();
    for (const listener of updates.listeners) listener({ state: 'available', version: '9.9.10' });
    expect(a.webContents.send).toHaveBeenCalledWith('update:status-changed', { state: 'available', version: '9.9.10' });
    expect(b.webContents.send).toHaveBeenCalledTimes(1);

    await ipc.invoke('update:set-check-on-startup', false);
    expect(await ipc.invoke('update:get-check-on-startup')).toBe(false);
    await ipc.invoke('update:check');
    await ipc.invoke('update:download');
    await ipc.invoke('update:quit-and-install');
  });
});

describe('baselines, MCP and sync-log channels', () => {
  it('recompute defaults its options, and status changes reach the renderer', async () => {
    const h = await harness();
    const recompute = vi.spyOn(h.app.baselineStore, 'recompute').mockResolvedValue(undefined);
    const win = openFakeWindow();
    registerBaselinesHandlers(h.app);
    await h.ipc.invoke('baselines:recompute');
    expect(recompute).toHaveBeenCalledWith(h.app.baselineEngineDeps, {});
    await h.ipc.invoke('baselines:recompute', { startFresh: true });
    expect(recompute).toHaveBeenLastCalledWith(h.app.baselineEngineDeps, { startFresh: true });
    expect(await h.ipc.invoke('baselines:status')).toEqual(h.app.baselineStore.getStatus());
    // Subscribing replays the current status to the open window.
    expect(win.webContents.send).toHaveBeenCalledWith('baselines:status-changed', h.app.baselineStore.getStatus());
    await h.app.baselineStore.resetConfig(h.app.baselineEngineDeps);
    expect(win.webContents.send.mock.calls.every(c => c[0] === 'baselines:status-changed')).toBe(true);
  });

  it('rejects baselines payloads the channels do not take, before they reach the store', async () => {
    const h = await harness();
    const create = vi.spyOn(h.app.baselineStore, 'create');
    const update = vi.spyOn(h.app.baselineStore, 'update');
    const setConfig = vi.spyOn(h.app.baselineStore, 'setConfig');
    const getDimensions = vi.spyOn(h.app.baselineEngineDeps, 'getQueryDimensions');
    registerBaselinesHandlers(h.app);
    // A payload of the wrong shape is refused before the dimensions are read.
    await expect(h.ipc.invoke('baselines:create', { scope: 'everything' })).rejects.toThrow('baselines:create: scope must be an object');
    expect(getDimensions).not.toHaveBeenCalled();
    await expect(h.ipc.invoke('baselines:create', { scope: { kind: 'filter', filters: { tag_team: ['payments'] } } }))
      .rejects.toThrow('baselines:create: scope.filters: "tag_team" is not a built-in dimension');
    await expect(h.ipc.invoke('baselines:create', { scope: { kind: 'filter', filters: { service: 'EC2' } } })).rejects.toThrow('baselines:create:');
    await expect(h.ipc.invoke('baselines:update', 'id-1', { manualBand: { mode: 'magic' } })).rejects.toThrow('baselines:update:');
    await expect(h.ipc.invoke('baselines:update', 'id-1', { manualBand: { mode: 'absolute', lower: Number.NaN } }))
      .rejects.toThrow('baselines:update: manualBand.lower must be a finite number');
    await expect(h.ipc.invoke('baselines:update', 'id-1', { manualBand: { mode: 'absolute', lower: -5 } }))
      .rejects.toThrow('baselines:update: manualBand.lower must be 0 or more');
    await expect(h.ipc.invoke('baselines:update', 'id-1', { manualBand: { mode: 'percentile', upper: 150 } }))
      .rejects.toThrow('baselines:update: manualBand.upper must be from 0 to 100');
    await expect(h.ipc.invoke('baselines:update', 'id-1', { triageStatus: 'done' })).rejects.toThrow('baselines:update: triageStatus');
    await expect(h.ipc.invoke('baselines:update', 42, {})).rejects.toThrow('baselines:update: expects a baseline id');
    await expect(h.ipc.invoke('baselines:set-config', { lookbackDays: -1 })).rejects.toThrow('baselines:set-config:');
    await expect(h.ipc.invoke('baselines:list', { sortBy: 'cost' })).rejects.toThrow('baselines:list: sortBy');
    await expect(h.ipc.invoke('baselines:drift', 'id-1', 7)).rejects.toThrow('baselines:drift: expects a dimension id');
    await expect(h.ipc.invoke('baselines:recompute', { startFresh: 'yes' })).rejects.toThrow('baselines:recompute: startFresh');
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(setConfig).not.toHaveBeenCalled();
  });

  it('hands the store the baselines payloads it does take', async () => {
    const h = await harness();
    const update = vi.spyOn(h.app.baselineStore, 'update').mockResolvedValue(null);
    const setConfig = vi.spyOn(h.app.baselineStore, 'setConfig');
    registerBaselinesHandlers(h.app);
    await h.ipc.invoke('baselines:update', 'id-1', { manualBand: null, note: { text: 'Reset', ticket: 'OPS-1' }, triageStatus: 'acting' });
    expect(update).toHaveBeenCalledWith(h.app.baselineEngineDeps, 'id-1', { manualBand: null, triageStatus: 'acting', note: { text: 'Reset', ticket: 'OPS-1' } });
    const { config } = h.app.baselineStore.getConfigState();
    await h.ipc.invoke('baselines:set-config', { ...config, grainDimensions: ['service'] });
    expect(setConfig).toHaveBeenCalledWith(h.app.baselineEngineDeps, { ...config, grainDimensions: ['service'] });
    // A day count the store itself may hand out (from COSTGOBLIN_BASELINES_* or
    // baselines.json) passes back unchanged with the field the page did edit.
    await h.ipc.invoke('baselines:set-config', { ...config, lookbackDays: 5000, grainDimensions: [] });
    expect(setConfig).toHaveBeenLastCalledWith(h.app.baselineEngineDeps, { ...config, lookbackDays: 5000, grainDimensions: [] });
    expect(await h.ipc.invoke('baselines:list', { triage: 'open', sortBy: 'potential', sortDir: 'desc', limit: 10 }))
      .toMatchObject({ items: [] });
  });

  it('serves and rotates the MCP token, and persists the enable switch', async () => {
    const h = await harness();
    registerMcpHandlers(h.app);
    expect(await h.ipc.invoke('mcp:get-running')).toBe(false);
    expect(await h.ipc.invoke('mcp:get-token')).toBe('token-1');
    expect(await h.ipc.invoke('mcp:regenerate-token')).toBe('token-2');
    expect(regenerateMcpToken).toHaveBeenCalledTimes(1);
    await h.ipc.invoke('mcp:set-running', true);
    expect(startMcpServer).toHaveBeenCalledWith(h.app);
    expect(JSON.parse(await readFile(join(h.ws.stateDir, 'ui-preferences.json'), 'utf-8'))).toMatchObject({ mcp: { enabled: true } });
    await expect(h.ipc.invoke('mcp:set-running', 'yes')).rejects.toThrow('mcp:set-running expects a boolean');
  });

  it('records renderer lines at a known level, ignores non-text, and relays every append', async () => {
    const ipc = newIpcScope();
    clearSyncLog();
    const win = openFakeWindow();
    registerSyncLogHandlers();
    await ipc.invoke('sync-log:record', 'warn', 'Checking S3');
    await ipc.invoke('sync-log:record', 'shout', 'Defaulted level');
    await ipc.invoke('sync-log:record', 'error', 42);
    for (const level of ['debug', 'error']) await ipc.invoke('sync-log:record', level, `at ${level}`);
    const lines = list(await ipc.invoke('sync-log:get')).map(l => [at(l, 'level'), at(l, 'message')]);
    expect(lines).toEqual([['warn', 'Checking S3'], ['info', 'Defaulted level'], ['debug', 'at debug'], ['error', 'at error']]);
    expect(win.webContents.send).toHaveBeenCalledWith('sync-log:append', expect.objectContaining({ message: 'Checking S3' }));
    await ipc.invoke('sync-log:clear');
    expect(await ipc.invoke('sync-log:get')).toEqual([]);
  });
});
