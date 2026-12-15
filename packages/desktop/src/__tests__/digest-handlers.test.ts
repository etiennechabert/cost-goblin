import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asDateString, asProviderName, logger, QUERY_CANCELLED_MESSAGE, sqlStringLiteral, writeTierLastSync } from '@costgoblin/core';
import type { DigestResult, DigestUnusualSpend, ProviderSourceSpec } from '@costgoblin/core';
import { digestCoverage, digestDimensions, DigestStore, type DigestStoreDeps } from '../main/digest-store.js';
import { parseDigestParams, registerDigestHandlers } from '@costgoblin/plugins/digest/main';
import { newIpcScope, notificationState, openFakeWindow, resetElectronFakes, shownNotifications } from './helpers/electron-fake.js';
import { createHarness, FIXTURE_AWS_PROVIDER, queryStatements, type Harness, type HarnessOptions } from './helpers/ipc-harness.js';

/** The What changed digest over the synthetic tree (January and February
 *  2026, read through February 27 at the fixture clock), with one line item
 *  added that no rule could call usual: a service that exists for one day. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);

const SPIKE_SERVICE = 'Spike Service';
const SPIKE_DAY = '2026-02-25';
const SPIKE_COST = 250_000;

const harnesses: Harness[] = [];

beforeEach(() => {
  resetElectronFakes();
  vi.stubEnv('COSTGOBLIN_HEADLESS', '');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const h of harnesses.splice(0)) await h.dispose();
});

async function harness(options: HarnessOptions = { config: 'single', data: 'synthetic' }): Promise<Harness> {
  const h = await createHarness(options);
  harnesses.push(h);
  registerDigestHandlers(h.app);
  return h;
}

/** One line item of `cost` dated `day`, under a service nothing else is
 *  billed for, shaped like one of February's own and written beside them as
 *  `<file>.parquet`. */
async function addLineItem(h: Harness, item: { day: string; service: string; cost: number; file: string }): Promise<void> {
  const dir = join(h.ws.dataDir, FIXTURE_AWS_PROVIDER, 'raw', 'daily-2026-02');
  const cost = `${String(item.cost)}::DOUBLE`;
  await h.db.runQuery(`COPY (
    SELECT template.* REPLACE (
      TIMESTAMP '${item.day} 00:00:00' AS ChargePeriodStart,
      '${item.service}' AS ServiceName,
      ${cost} AS EffectiveCost, ${cost} AS BilledCost, ${cost} AS ListCost, ${cost} AS ContractedCost)
    FROM (SELECT * FROM read_parquet(${sqlStringLiteral(join(dir, 'data.parquet'))})
          WHERE ServiceName = 'Amazon Elastic Compute Cloud' AND PricingCategory = 'Standard'
          ORDER BY ChargePeriodStart, ResourceId LIMIT 1) AS template
  ) TO ${sqlStringLiteral(join(dir, `${item.file}.parquet`))} (FORMAT PARQUET)`);
}

/** The line item no rule could call usual: a service that exists for one day. */
async function addSpike(h: Harness): Promise<void> {
  await addLineItem(h, { day: SPIKE_DAY, service: SPIKE_SERVICE, cost: SPIKE_COST, file: 'spike' });
}

function isDigest(value: unknown): value is DigestResult {
  return typeof value === 'object' && value !== null && 'unusual' in value && 'movers' in value;
}

async function getDigest(h: Harness, params: unknown): Promise<DigestResult> {
  const result = await h.ipc.invoke('digest:get', params);
  if (!isDigest(result)) throw new Error('digest:get did not return a digest');
  return result;
}

function spikeOf(findings: readonly DigestUnusualSpend[]): DigestUnusualSpend | undefined {
  return findings.find((f) => f.dimension.id === 'service' && f.entity === SPIKE_SERVICE);
}

/** A second store over a harness's workspace and state file, built as the
 *  app builds its own, with some of what it is given replaced. */
function storeOver(h: Harness, overrides: Partial<DigestStoreDeps>): DigestStore {
  return new DigestStore({
    dataDir: h.ctx.dataDir,
    statePath: join(h.ws.stateDir, 'digest.json'),
    now: h.ctx.now,
    getQueryProviders: h.app.getQueryProviders,
    getQueryDimensions: h.app.getQueryDimensions,
    getQueryCostScope: h.app.getQueryCostScope,
    getAccountMap: h.app.getAccountMap,
    getAccountReverseMap: h.app.getAccountReverseMap,
    getOrgAccountsPath: h.app.getOrgAccountsPath,
    runPreparedQuery: h.app.runPreparedQuery,
    rollupStore: h.app.rollupStore,
    ...overrides,
  });
}

async function readState(h: Harness): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(await readFile(join(h.ws.stateDir, 'digest.json'), 'utf-8'));
  if (typeof parsed !== 'object' || parsed === null) throw new Error('digest.json holds no object');
  return { ...parsed };
}

describe('digest:get', () => {
  it('opens on the newest week with settled data and finds the spike in it', async () => {
    const h = await harness();
    await addSpike(h);
    const digest = await getDigest(h, { granularity: 'weekly' });

    expect(digest.period).toEqual({ start: '2026-02-23', end: '2026-03-01', label: 'W9 2026' });
    expect(digest.comparedThrough).toBe('2026-02-27');
    expect(digest.previous).toEqual({ start: '2026-02-16', end: '2026-02-20' });
    expect(digest.newestDay).toBe('2026-02-27');
    expect(digest.oldestDay).toBe('2025-12-29');
    expect(spikeOf(digest.unusual)).toMatchObject({ start: SPIKE_DAY, end: SPIKE_DAY, actual: SPIKE_COST, expected: 0, excess: SPIKE_COST });
    expect(digest.movers.find((m) => m.entity === SPIKE_SERVICE)).toMatchObject({ kind: 'new', previous: 0, delta: SPIKE_COST });
    // Largest first, in both lists.
    const sizes = digest.unusual.map((f) => Math.abs(f.excess));
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
    // The spike week's total is the previous one's plus more than the spike.
    expect(digest.total).toBeGreaterThan(SPIKE_COST);
    // The strip: the weeks that have data, this one last.
    expect(digest.history.at(-1)).toMatchObject({ start: '2026-02-23', label: 'W9 2026' });
    expect(digest.history[0]?.start).toBe('2025-12-29');
    // The running week is forecast through Sunday; the weeks that are over aren't.
    const running = digest.history.at(-1);
    expect(running?.forecast ?? 0).toBeGreaterThan(running?.total ?? 0);
    expect(digest.history.slice(0, -1).every((p) => p.forecast === null)).toBe(true);
    expect(digest.history.reduce((sum, p) => sum + p.total, 0)).toBeGreaterThan(digest.total);
  });

  it('reads every dimension in one scan, never the resource-level ones', async () => {
    const h = await harness();
    const digest = await getDigest(h, { granularity: 'monthly', day: '2026-02-10' });
    expect(digest.period).toEqual({ start: '2026-02-01', end: '2026-02-28', label: 'Feb 2026' });
    expect(digest.previous).toEqual({ start: '2026-01-01', end: '2026-01-27' });
    // One scan for the dimensions, one for the strip's daily totals.
    const scans = queryStatements(h.db).filter((sql) => sql.includes('GROUPING SETS'));
    expect(scans).toHaveLength(2);
    expect(scans.filter((sql) => sql.includes(' AS d0'))).toHaveLength(1);
    const ids = digestDimensions(await h.app.getQueryDimensions()).map((d) => d.id);
    expect(ids).toContain('service');
    expect(ids).toContain('tag_team');
    expect(ids).not.toContain('resource_id');
    // A dimension with one value in the data is not reported on.
    for (const d of digest.dimensions) expect(ids).toContain(d.id);
  });

  it('has nothing to compare the first period with', async () => {
    const h = await harness();
    const digest = await getDigest(h, { granularity: 'monthly', day: '2026-01-15' });
    expect(digest).toMatchObject({ comparedThrough: '2026-01-31', previous: null, previousTotal: null, movers: [] });
    expect(digest.total).toBeGreaterThan(0);
  });

  it('is empty past the newest settled day and in a workspace with no data', async () => {
    const h = await harness();
    const future = await getDigest(h, { granularity: 'weekly', day: '2026-03-10' });
    expect(future).toMatchObject({ comparedThrough: null, total: 0, unusual: [], movers: [], newestDay: '2026-02-27' });

    const empty = await harness({ config: 'single' });
    expect(await getDigest(empty, { granularity: 'weekly' })).toMatchObject({
      comparedThrough: null, unusual: [], movers: [], history: [], newestDay: null, oldestDay: null,
    });
  });

  it('opens on the newest week that has data when the last sync is old', async () => {
    const h = await harness({ config: 'single', data: 'synthetic', now: () => Date.parse('2026-06-15T12:00:00Z') });
    const digest = await getDigest(h, { granularity: 'weekly' });
    expect(digest.period).toEqual({ start: '2026-02-23', end: '2026-03-01', label: 'W9 2026' });
    expect(digest).toMatchObject({ comparedThrough: '2026-02-28', newestDay: '2026-02-28' });
    expect(digest.history.at(-1)?.start).toBe('2026-02-23');
  });

  it('counts the freshness lag from the last sync, whose newest days were still being billed', async () => {
    const h = await harness();
    await writeTierLastSync(h.ws.dataDir, asProviderName(FIXTURE_AWS_PROVIDER), 'daily', '2026-02-20T09:00:00.000Z');
    const digest = await getDigest(h, { granularity: 'weekly' });
    expect(digest.period.label).toBe('W8 2026');
    expect(digest).toMatchObject({ comparedThrough: '2026-02-18', newestDay: '2026-02-18' });
    // A sync time in the future (a clock that was wrong) reads as now.
    await writeTierLastSync(h.ws.dataDir, asProviderName(FIXTURE_AWS_PROVIDER), 'daily', '2027-01-01T00:00:00.000Z');
    expect((await getDigest(h, { granularity: 'weekly' })).newestDay).toBe('2026-02-27');
  });

  it('reads no day of a month that was never synced', async () => {
    // A late charge filed with February, dated in March and in December:
    // months the workspace has no export of.
    const late = { service: 'Late Charges', cost: 9_000_000 };
    const plain = await harness({ config: 'single', data: 'synthetic', now: () => Date.parse('2026-06-15T12:00:00Z') });
    const h = await harness({ config: 'single', data: 'synthetic', now: () => Date.parse('2026-06-15T12:00:00Z') });
    await addLineItem(h, { ...late, day: '2026-03-05', file: 'late-march' });
    await addLineItem(h, { ...late, day: '2025-12-30', file: 'late-december' });

    const digest = await getDigest(h, { granularity: 'monthly' });
    expect(digest.period.label).toBe('Feb 2026');
    expect(digest.newestDay).toBe('2026-02-28');
    expect(digest.oldestDay).toBe('2026-01-01');
    expect(digest.history.map((p) => p.label)).toEqual(['Jan 2026', 'Feb 2026']);

    // March has nothing, not a month that fell to one charge.
    const march = await getDigest(h, { granularity: 'monthly', day: '2026-03-10' });
    expect(march).toMatchObject({ comparedThrough: null, total: 0, unusual: [], movers: [] });

    // The week that holds both December 30 and January 1 counts January's days only.
    const week = { granularity: 'weekly', day: '2026-01-01' };
    expect((await getDigest(h, week)).total).toBe((await getDigest(plain, week)).total);
  });

  it('refuses a request that names no period it knows', async () => {
    const h = await harness();
    await expect(h.ipc.invoke('digest:get', { granularity: 'daily' })).rejects.toThrow('weekly or monthly');
    await expect(h.ipc.invoke('digest:get', null)).rejects.toThrow('weekly or monthly');
    await expect(h.ipc.invoke('digest:get', { granularity: 'weekly', day: '2026-02-30' })).rejects.toThrow('YYYY-MM-DD');
    await expect(h.ipc.invoke('digest:get', { granularity: 'weekly', day: 20260210 })).rejects.toThrow('YYYY-MM-DD');
    expect(parseDigestParams({ granularity: 'monthly', day: '2026-02-10', origin: 7 })).toEqual({ granularity: 'monthly', day: '2026-02-10', origin: undefined });
  });
});

describe('the scan after a sync', () => {
  it('notifies once about new unusual spend and remembers it', async () => {
    const h = await harness();
    const win = openFakeWindow();
    await addSpike(h);

    const fresh = await h.app.digestStore.scan();
    expect(spikeOf(fresh)).toMatchObject({ start: SPIKE_DAY, excess: SPIKE_COST });
    expect(fresh.every((f) => f.excess > 0)).toBe(true);
    expect(shownNotifications).toHaveLength(1);
    expect(shownNotifications[0]?.title).toMatch(/^Unusual spend on /);
    expect(shownNotifications[0]?.body).toContain('usually about');
    expect(win.webContents.send).toHaveBeenCalledWith('digest:event', { type: 'status', status: { notificationsEnabled: true, unseen: fresh.length } });

    const state = await readState(h);
    expect(state['scannedThrough']).toBe('2026-02-27');
    expect(Object.keys(state['announced'] ?? {})).toHaveLength(fresh.length);

    // The same data again: nothing new, so nothing shown.
    expect(await h.app.digestStore.scan()).toEqual([]);
    expect(shownNotifications).toHaveLength(1);
    expect(await h.ipc.invoke('digest:status')).toEqual({ notificationsEnabled: true, unseen: fresh.length });
  });

  it('brings the window forward on the finding\'s week when the notification is clicked', async () => {
    const h = await harness();
    const win = openFakeWindow();
    win.isMinimized.mockReturnValue(true);
    await addSpike(h);
    const [top] = await h.app.digestStore.scan();
    shownNotifications[0]?.click();
    expect(win.restore).toHaveBeenCalledOnce();
    expect(win.show).toHaveBeenCalledOnce();
    expect(win.focus).toHaveBeenCalledOnce();
    expect(win.webContents.send).toHaveBeenLastCalledWith('digest:event', { type: 'open', granularity: 'weekly', day: top?.start });
  });

  it('counts what it found without notifying when the user turned that off', async () => {
    const h = await harness();
    const win = openFakeWindow();
    expect(await h.ipc.invoke('digest:set-notifications', false)).toEqual({ notificationsEnabled: false, unseen: 0 });
    expect(win.webContents.send).toHaveBeenCalledWith('digest:event', { type: 'status', status: { notificationsEnabled: false, unseen: 0 } });
    await addSpike(h);
    const fresh = await h.app.digestStore.scan();
    expect(fresh.length).toBeGreaterThan(0);
    expect(shownNotifications).toEqual([]);
    expect(await h.ipc.invoke('digest:status')).toEqual({ notificationsEnabled: false, unseen: fresh.length });

    // Opening the page clears the count and keeps the choice.
    expect(await h.ipc.invoke('digest:mark-seen')).toEqual({ notificationsEnabled: false, unseen: 0 });
    expect(await h.ipc.invoke('digest:mark-seen')).toEqual({ notificationsEnabled: false, unseen: 0 });
    expect(await h.ipc.invoke('digest:set-notifications', 'yes')).toEqual({ notificationsEnabled: false, unseen: 0 });
  });

  it('notifies nothing while the Digest plugin is off, and does once it is back on', async () => {
    const h = await harness();
    const plugins = join(h.ws.configDir, 'plugins.yaml');
    await writeFile(plugins, 'plugins:\n  digest: false\n');
    await addSpike(h);
    const fresh = await h.app.digestStore.scan();
    expect(fresh.length).toBeGreaterThan(0);
    expect(shownNotifications).toEqual([]);
    expect(await h.ipc.invoke('digest:status')).toEqual({ notificationsEnabled: true, unseen: fresh.length });

    await writeFile(plugins, 'plugins:\n  digest: true\n');
    await addLineItem(h, { day: '2026-02-26', service: 'Another Spike Service', cost: SPIKE_COST, file: 'another-spike' });
    expect((await h.app.digestStore.scan()).length).toBeGreaterThan(0);
    expect(shownNotifications).toHaveLength(1);
  });

  it('shows nothing where no notification can be shown or the window is hidden', async () => {
    const h = await harness();
    await addSpike(h);
    notificationState.supported = false;
    expect((await h.app.digestStore.scan()).length).toBeGreaterThan(0);
    expect(shownNotifications).toEqual([]);

    const hidden = await harness();
    await addSpike(hidden);
    vi.stubEnv('COSTGOBLIN_HEADLESS', '1');
    expect((await hidden.app.digestStore.scan()).length).toBeGreaterThan(0);
    expect(shownNotifications).toEqual([]);
  });

  it('looks back to the last scan, a week at least and a month at most', async () => {
    const h = await harness();
    // Announced long ago, and scanned through a day two months back.
    await writeFile(join(h.ws.stateDir, 'digest.json'), JSON.stringify({
      notifications: true,
      announced: { 'service\u0000Old\u00002025-12-01': '2025-12-01', 'service\u0000Recent\u00002026-02-20': '2026-02-20', broken: 7 },
      unseen: 2,
      scannedThrough: '2025-12-20',
    }));
    await addSpike(h);
    const fresh = await h.app.digestStore.scan();
    expect(spikeOf(fresh)).toBeDefined();
    const state = await readState(h);
    const announced = Object.keys(state['announced'] ?? {});
    // A later scan judges no day before January 14: the month it looks back
    // from this one's newest day, and the two weeks it judges before that.
    expect(announced).not.toContain('service\u0000Old\u00002025-12-01');
    expect(announced).toContain('service\u0000Recent\u00002026-02-20');
    expect(state['unseen']).toBe(2 + fresh.length);
    const scan = queryStatements(h.db).find((sql) => sql.includes('GROUPING SETS'));
    expect(scan).toBeDefined();
  });

  it('runs a scan again when a view\'s navigation cancelled its query', async () => {
    const h = await createHarness({ config: 'single', data: 'synthetic' });
    harnesses.push(h);
    await addSpike(h);
    const run = h.db.runPreparedQuery.bind(h.db);
    let cancelled = 0;
    vi.spyOn(h.db, 'runPreparedQuery').mockImplementation((sql, params, onStarted) => {
      if (sql.includes('GROUPING SETS') && cancelled < 2) {
        cancelled += 1;
        return Promise.reject(new Error(QUERY_CANCELLED_MESSAGE));
      }
      return run(sql, params, onStarted);
    });
    const store = storeOver(h, { runPreparedQuery: (sql, params) => h.db.runPreparedQuery(sql, params), retryDelayMs: 1 });
    expect(spikeOf(await store.scan())).toBeDefined();
    expect(cancelled).toBe(2);
  });

  it('does not announce a run again once its first day is behind the days it looks at', async () => {
    // Scanned on two days running: through February 20, then through the
    // 21st, when the week looked at starts a day after the run does.
    const h = await harness({ config: 'single', data: 'synthetic', now: () => Date.parse('2026-02-22T12:00:00Z') });
    await addLineItem(h, { day: '2026-02-14', service: SPIKE_SERVICE, cost: SPIKE_COST, file: 'spike-1' });
    await addLineItem(h, { day: '2026-02-15', service: SPIKE_SERVICE, cost: SPIKE_COST, file: 'spike-2' });
    expect(spikeOf(await h.app.digestStore.scan())).toMatchObject({ start: '2026-02-14', end: '2026-02-15' });

    const nextDay = storeOver(h, { now: () => Date.parse('2026-02-23T12:00:00Z') });
    expect(spikeOf(await nextDay.scan())).toBeUndefined();
    const state = await readState(h);
    expect(state['scannedThrough']).toBe('2026-02-21');
    const spikeKeys = Object.keys(state['announced'] ?? {}).filter((key) => key.startsWith(`service\u0000${SPIKE_SERVICE}\u0000`));
    expect(spikeKeys).toEqual([`service\u0000${SPIKE_SERVICE}\u00002026-02-14`]);
  });

  it('joins a scan already running, then runs once more for what arrived meanwhile', async () => {
    const h = await harness();
    await addSpike(h);
    const first = h.app.digestStore.scan();
    const second = h.app.digestStore.scan();
    expect(second).toBe(first);
    expect((await first).length).toBeGreaterThan(0);
    // The follow-up scan finds nothing new and settles on its own.
    await vi.waitFor(async () => { expect(await h.app.digestStore.scan()).toEqual([]); });
    expect(shownNotifications).toHaveLength(1);
  });

  it('logs the failure of the scan it runs once more, whose promise nobody holds', async () => {
    const h = await harness();
    await addSpike(h);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    let scans = 0;
    const store = storeOver(h, {
      runPreparedQuery: (sql, params, materialized) => {
        if (sql.includes('GROUPING SETS')) scans += 1;
        return scans > 1 ? Promise.reject(new Error('engine stopped')) : h.app.runPreparedQuery(sql, params, materialized);
      },
    });
    const first = store.scan();
    expect(store.scan()).toBe(first);
    expect((await first).length).toBeGreaterThan(0);
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('digest: scan failed: engine stopped'); });
  });
});

describe('sync hooks', () => {
  it('scans once the sync\'s rollup re-roll has settled, and logs a failed scan', async () => {
    const h = await harness();
    newIpcScope();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const scan = vi.spyOn(h.app.digestStore, 'scan').mockRejectedValueOnce(new Error('engine stopped'));
    h.app.scanDigest();
    await vi.waitFor(() => { expect(scan).toHaveBeenCalledOnce(); });
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('digest: scan failed: engine stopped'); });
  });

  it('does not scan while the Digest plugin is off', async () => {
    const h = await harness();
    newIpcScope();
    await writeFile(join(h.ws.configDir, 'plugins.yaml'), 'plugins:\n  digest: false\n');
    const scan = vi.spyOn(h.app.digestStore, 'scan');
    h.app.scanDigest();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(scan).not.toHaveBeenCalled();
  });
});

describe('digestCoverage', () => {
  const cutoff = asDateString('2026-06-10');
  const provider = (spec: Pick<ProviderSourceSpec, 'availablePeriods' | 'periodDays'>): Pick<ProviderSourceSpec, 'availablePeriods' | 'periodDays'> => spec;

  it('counts every day when a provider\'s months are not known', () => {
    expect(digestCoverage([provider({})], cutoff)).toEqual({ months: null, oldestDay: null, newestDay: cutoff });
  });

  it('has no newest day without a synced month up to the cutoff', () => {
    expect(digestCoverage([], cutoff)).toMatchObject({ oldestDay: null, newestDay: null });
    expect(digestCoverage([provider({ availablePeriods: [] })], cutoff)).toMatchObject({ oldestDay: null, newestDay: null });
    expect(digestCoverage([provider({ availablePeriods: ['2026-07'] })], cutoff)).toMatchObject({ oldestDay: '2026-07-01', newestDay: null });
  });

  it('takes the newest day the files hold, of a synced month, up to the cutoff', () => {
    const coverage = digestCoverage([provider({
      availablePeriods: ['2026-04', '2026-05'],
      periodDays: { '2026-04': ['2026-03-31', '2026-04-01', '2026-04-30'], '2026-05': ['2026-05-01', '2026-05-20', '2026-06-02', '2026-07-01'] },
    })], cutoff);
    expect(coverage).toMatchObject({ oldestDay: '2026-04-01', newestDay: '2026-05-20' });
    expect([...coverage.months ?? []]).toEqual(['2026-04', '2026-05']);
  });

  it('counts a month whole, or up to the cutoff, when the days it holds are not known', () => {
    expect(digestCoverage([provider({ availablePeriods: ['2026-04', '2026-05'] })], cutoff).newestDay).toBe('2026-05-31');
    expect(digestCoverage([provider({ availablePeriods: ['2026-05', '2026-06'] })], cutoff).newestDay).toBe(cutoff);
    // Any provider's newest day is the workspace's.
    expect(digestCoverage([
      provider({ availablePeriods: ['2026-03'] }),
      provider({ availablePeriods: ['2026-05'], periodDays: { '2026-05': ['2026-05-07'] } }),
    ], cutoff)).toMatchObject({ oldestDay: '2026-03-01', newestDay: '2026-05-07' });
  });
});
