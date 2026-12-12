import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sqlStringLiteral } from '@costgoblin/core';
import { registerQueryHandlers } from '../main/handlers/query.js';
import { at, createHarness, FEBRUARY_READABLE_NOW_MS, FIXTURE_AWS_PROVIDER, list, num, queryStatements, setCostScopeLag, str, type Harness, type HarnessOptions } from './helpers/ipc-harness.js';

/** The Commitments page's channels, end to end against a real (in-process)
 *  DuckDB over a copy of the synthetic tree, whose one savings plan covers
 *  EC2 usage on every day and leaves a part unused. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);

const FEBRUARY = { start: '2026-02-01', end: '2026-02-28' };
const NO_DATA = { start: '2025-03-01', end: '2025-03-31' };
const PLAN = 'arn:aws:savingsplans::100000000000:savingsplan/sp-fixture-1';

const harnesses: Harness[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
});

async function queryApp(options: HarnessOptions = { data: 'synthetic', now: () => FEBRUARY_READABLE_NOW_MS }): Promise<Harness> {
  const h = await createHarness(options);
  registerQueryHandlers(h.app);
  harnesses.push(h);
  return h;
}

/** February's commitment sums, read straight off the raw file. */
async function rawSums(h: Harness): Promise<{ used: number; unused: number; covered: number }> {
  const glob = sqlStringLiteral(`${h.ws.dataDir}/${FIXTURE_AWS_PROVIDER}/raw/daily-2026-02/*.parquet`);
  const [row] = await h.db.runQuery(`
    SELECT
      CAST(SUM(EffectiveCost) FILTER (CommitmentDiscountStatus = 'Used') AS DOUBLE) AS used,
      CAST(SUM(EffectiveCost) FILTER (CommitmentDiscountStatus = 'Unused') AS DOUBLE) AS unused,
      CAST(SUM(ContractedCost) FILTER (CommitmentDiscountStatus = 'Used') AS DOUBLE) AS covered
    FROM read_parquet(${glob})
    WHERE ChargeCategory = 'Usage'`);
  return { used: num(row?.['used']), unused: num(row?.['unused']), covered: num(row?.['covered']) };
}

describe('query:commitments', () => {
  it('sums the plan\'s used and unused cost and the usage it covered', async () => {
    const h = await queryApp();
    const expected = await rawSums(h);
    const result = await h.ipc.invoke('query:commitments', { dateRange: FEBRUARY });
    expect(at(result, 'dateRange')).toEqual(FEBRUARY);
    expect(num(at(result, 'totals', 'usedCost'))).toBeCloseTo(expected.used, 6);
    expect(num(at(result, 'totals', 'unusedCost'))).toBeCloseTo(expected.unused, 6);
    expect(num(at(result, 'totals', 'coveredOnDemandCost'))).toBeCloseTo(expected.covered, 6);
    expect(expected.used).toBeGreaterThan(0);
    expect(expected.unused).toBeGreaterThan(0);
    // The plan covers EC2 instance hours, and EC2 runs some on demand too.
    expect(num(at(result, 'totals', 'uncoveredOnDemandCost'))).toBeGreaterThan(0);
    expect(list(at(result, 'byType')).map(t => str(at(t, 'type')))).toEqual(['SavingsPlan']);
  });

  it('gives one series point a day, adding up to the totals', async () => {
    const h = await queryApp();
    const result = await h.ipc.invoke('query:commitments', { dateRange: FEBRUARY });
    const series = list(at(result, 'series'));
    expect(series).toHaveLength(28);
    expect(at(series[0], 'date')).toBe('2026-02-01');
    const used = series.reduce<number>((sum, p) => sum + num(at(p, 'usedCost')), 0);
    expect(used).toBeCloseTo(num(at(result, 'totals', 'usedCost')), 6);
    const monthly = await h.ipc.invoke('query:commitments', { dateRange: FEBRUARY, granularity: 'monthly' });
    expect(list(at(monthly, 'series')).map(p => at(p, 'date'))).toEqual(['2026-02-01']);
    expect(num(at(monthly, 'totals', 'uncoveredOnDemandCost'))).toBeCloseTo(num(at(result, 'totals', 'uncoveredOnDemandCost')), 6);
  });

  it('reads a series by the hour off the hourly files, its hours adding up to the daily series', async () => {
    const h = await queryApp();
    // The hourly files hold February's last seven days.
    const week = { start: '2026-02-22', end: '2026-02-28' };
    const daily = await h.ipc.invoke('query:commitments', { dateRange: week });
    const before = queryStatements(h.db).length;
    const hourly = await h.ipc.invoke('query:commitments', { dateRange: week, granularity: 'hourly' });
    const series = list(at(hourly, 'series'));
    expect(series.length).toBeGreaterThanOrEqual(7);
    for (const point of series) expect(str(at(point, 'date'))).toMatch(/^2026-02-2[2-8] \d{2}:00$/);
    for (const sum of ['usedCost', 'unusedCost', 'coveredOnDemandCost', 'uncoveredOnDemandCost']) {
      expect(num(at(hourly, 'totals', sum))).toBeCloseTo(num(at(daily, 'totals', sum)), 6);
    }
    expect(num(at(hourly, 'totals', 'unusedCost'))).toBeGreaterThan(0);
    // The series comes from the hourly files. The list of whole days stays on
    // the daily ones: it is the daily request's query, answered from its run.
    const [seriesSql, ...others] = queryStatements(h.db).slice(before);
    expect(seriesSql).toContain('/raw/hourly-2026-02/');
    expect(seriesSql).not.toContain('/raw/daily-');
    expect(others).toEqual([]);
    expect(list(at(hourly, 'commitments'))).toEqual(list(at(daily, 'commitments')));
  });

  // The synthetic bill has a row of spot instance hours a day, at a third of
  // its list price: 84 over February, 252 on demand.
  it('gives the spot usage beside the figures, by the day, the hour and the entity', async () => {
    const h = await queryApp();
    const result = await h.ipc.invoke('query:commitments', { dateRange: FEBRUARY });
    expect(num(at(result, 'spot', 'cost'))).toBeCloseTo(84, 6);
    expect(num(at(result, 'spot', 'onDemandCost'))).toBeCloseTo(252, 6);
    const series = list(at(result, 'series'));
    expect(series.reduce<number>((sum, p) => sum + num(at(p, 'spot', 'cost')), 0)).toBeCloseTo(84, 6);
    expect(series.every(p => num(at(p, 'spot', 'cost')) > 0)).toBe(true);

    const week = { start: '2026-02-22', end: '2026-02-28' };
    const daily = await h.ipc.invoke('query:commitments', { dateRange: week });
    const hourly = await h.ipc.invoke('query:commitments', { dateRange: week, granularity: 'hourly' });
    expect(num(at(daily, 'spot', 'cost'))).toBeGreaterThan(0);
    expect(num(at(hourly, 'spot', 'cost'))).toBeCloseTo(num(at(daily, 'spot', 'cost')), 6);
    expect(num(at(hourly, 'spot', 'onDemandCost'))).toBeCloseTo(num(at(daily, 'spot', 'onDemandCost')), 6);

    const split = await h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy: 'service' });
    const rows = list(at(split, 'rows'));
    expect(rows.filter(r => num(at(r, 'spotCost')) !== 0).map(r => at(r, 'entity'))).toEqual(['Amazon Elastic Compute Cloud']);
    expect(rows.reduce<number>((sum, r) => sum + num(at(r, 'spotCost')), 0)).toBeCloseTo(84, 6);
  });

  it('answers nothing for a series by the hour over days the hourly files do not hold', async () => {
    const h = await queryApp();
    const result = await h.ipc.invoke('query:commitments', { dateRange: { start: '2026-01-01', end: '2026-01-31' }, granularity: 'hourly' });
    expect(list(at(result, 'series'))).toEqual([]);
    expect(num(at(result, 'totals', 'usedCost'))).toBe(0);
  });

  it('lists the plan with its purchase line and its holder\'s name', async () => {
    const h = await queryApp();
    const result = await h.ipc.invoke('query:commitments', { dateRange: FEBRUARY });
    expect(at(result, 'commitmentCount')).toBe(1);
    expect(at(result, 'commitments', 0)).toMatchObject({
      provider: FIXTURE_AWS_PROVIDER,
      id: PLAN,
      type: 'SavingsPlan',
      description: 'Savings Plan recurring fee',
      service: 'Savings Plans for AWS Compute usage',
      accountId: '100000000000',
      // The fixture's export has neither ChargeFrequency nor SkuPriceId:
      // nothing says how the plan was bought, when, or whether it ended.
      offer: null,
      billedFrom: null,
      endsAt: null,
    });
    expect(num(at(result, 'commitments', 0, 'unusedCost'))).toBeCloseTo(num(at(result, 'totals', 'unusedCost')), 6);
  });

  it('caps the range at the freshness lag and reports the range read', async () => {
    const h = await queryApp({ data: 'synthetic' });
    await setCostScopeLag(h.ws, 7);
    const lagged = { start: '2026-02-01', end: '2026-02-22' };
    const capped = await h.ipc.invoke('query:commitments', { dateRange: FEBRUARY });
    expect(at(capped, 'dateRange')).toEqual(lagged);
    expect(list(at(capped, 'series'))).toHaveLength(22);
    const explicit = await h.ipc.invoke('query:commitments', { dateRange: lagged });
    expect(num(at(capped, 'totals', 'usedCost'))).toBeGreaterThan(0);
    expect(num(at(capped, 'totals', 'usedCost'))).toBeCloseTo(num(at(explicit, 'totals', 'usedCost')), 6);
  });

  it('answers nothing, without querying, for a range within the lag or with no data', async () => {
    const h = await queryApp({ data: 'synthetic' });
    await setCostScopeLag(h.ws, 7);
    const before = queryStatements(h.db).length;
    const withinLag = { start: '2026-02-25', end: '2026-02-28' };
    const empty = { totals: { usedCost: 0, unusedCost: 0, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0 }, spot: { cost: 0, onDemandCost: 0 }, byType: [], series: [], commitments: [], commitmentCount: 0, endedUnused: { cost: 0, count: 0, ofCost: 0 } };
    expect(await h.ipc.invoke('query:commitments', { dateRange: withinLag })).toEqual({ dateRange: withinLag, ...empty });
    expect(await h.ipc.invoke('query:commitments', { dateRange: NO_DATA })).toEqual({ dateRange: NO_DATA, ...empty });
    expect(await h.ipc.invoke('query:commitment-coverage', { dateRange: withinLag, groupBy: 'service' })).toEqual({ dateRange: withinLag, rows: [], entityCount: 0 });
    expect(await h.ipc.invoke('query:commitment-coverage', { dateRange: NO_DATA, groupBy: 'service' })).toEqual({ dateRange: NO_DATA, rows: [], entityCount: 0 });
    expect(queryStatements(h.db)).toHaveLength(before);
  });
});

describe('query:commitment-coverage', () => {
  it('splits the covered and on-demand usage by a dimension, adding up to the totals', async () => {
    const h = await queryApp();
    const totals = at(await h.ipc.invoke('query:commitments', { dateRange: FEBRUARY }), 'totals');
    for (const groupBy of ['service', 'region', 'tag_team']) {
      const coverage = await h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy });
      const rows = list(at(coverage, 'rows'));
      expect(rows.length).toBeGreaterThan(0);
      expect(at(coverage, 'entityCount')).toBe(rows.length);
      const sum = (key: string): number => rows.reduce<number>((s, r) => s + num(at(r, key)), 0);
      expect(sum('usedCost')).toBeCloseTo(num(at(totals, 'usedCost')), 6);
      expect(sum('coveredOnDemandCost')).toBeCloseTo(num(at(totals, 'coveredOnDemandCost')), 6);
      expect(sum('uncoveredOnDemandCost')).toBeCloseTo(num(at(totals, 'uncoveredOnDemandCost')), 6);
    }
  });

  it('names accounts as the cost pages do, merging those that share a name', async () => {
    const h = await queryApp();
    const byId = list(at(await h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy: 'account' }), 'rows'));
    const ids = byId.map(r => str(at(r, 'entity')));
    const [first, second] = ids;
    if (first === undefined || second === undefined) throw new Error('expected at least two accounts');
    await writeFile(join(h.ws.stateDir, 'org-accounts.json'), JSON.stringify({
      orgId: 'o-1',
      syncedAt: '2026-02-20T00:00:00Z',
      accounts: [first, second].map(id => ({ id, name: 'Shared Name', ouPath: '/Root', tags: {} })),
    }));
    h.app.state.accountMap = null;
    h.app.state.accountReverseMap = null;
    const named = list(at(await h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy: 'account' }), 'rows'));
    expect(named).toHaveLength(byId.length - 1);
    const shared = named.find(r => at(r, 'entity') === 'Shared Name');
    expect(num(at(shared, 'coveredOnDemandCost'))).toBeCloseTo(num(at(byId[0], 'coveredOnDemandCost')) + num(at(byId[1], 'coveredOnDemandCost')), 6);
  });

  it('refuses a group-by that is no configured dimension', async () => {
    const h = await queryApp();
    await expect(h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy: 'nope' })).rejects.toThrow(/Unknown dimension/);
  });
});

describe('usage filters', () => {
  const SUMS = ['usedCost', 'unusedCost', 'coveredOnDemandCost', 'uncoveredOnDemandCost'] as const;

  it('narrows the figures to each entity of the coverage split, the unused cost adding up to the whole', async () => {
    const h = await queryApp();
    const whole = await h.ipc.invoke('query:commitments', { dateRange: FEBRUARY });
    for (const dimension of ['service', 'tag_team']) {
      const rows = list(at(await h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy: dimension }), 'rows'));
      expect(rows.length).toBeGreaterThan(0);
      let unused = 0;
      for (const row of rows) {
        const part = await h.ipc.invoke('query:commitments', { dateRange: FEBRUARY, filters: { [dimension]: [str(at(row, 'entity'))] } });
        for (const sum of ['usedCost', 'coveredOnDemandCost', 'uncoveredOnDemandCost']) expect(num(at(part, 'totals', sum))).toBeCloseTo(num(at(row, sum)), 6);
        const series = list(at(part, 'series'));
        expect(series.reduce<number>((total, p) => total + num(at(p, 'unusedCost')), 0)).toBeCloseTo(num(at(part, 'totals', 'unusedCost')), 6);
        unused += num(at(part, 'totals', 'unusedCost'));
      }
      // The plan's unused cost goes to what it paid for, by its share of that.
      expect(unused).toBeCloseTo(num(at(whole, 'totals', 'unusedCost')), 6);
    }
  });

  it('filters a series by the hour as it filters one by the day, and lists the plan for the usage it paid for', async () => {
    const h = await queryApp();
    const week = { start: '2026-02-22', end: '2026-02-28' };
    const filters = { service: ['Amazon Elastic Compute Cloud'] };
    const daily = await h.ipc.invoke('query:commitments', { dateRange: week, filters });
    const before = queryStatements(h.db).length;
    const hourly = await h.ipc.invoke('query:commitments', { dateRange: week, granularity: 'hourly', filters });
    for (const sum of SUMS) expect(num(at(hourly, 'totals', sum))).toBeCloseTo(num(at(daily, 'totals', sum)), 6);
    expect(num(at(daily, 'totals', 'unusedCost'))).toBeGreaterThan(0);
    const [seriesSql] = queryStatements(h.db).slice(before);
    expect(seriesSql).toContain('/raw/hourly-2026-02/');
    expect(list(at(daily, 'commitments')).map(c => at(c, 'id'))).toEqual([PLAN]);
    // A service the plan paid nothing for has none of it.
    const other = await h.ipc.invoke('query:commitments', { dateRange: week, filters: { service: ['Amazon Simple Storage Service'] } });
    expect(at(other, 'commitments')).toEqual([]);
    expect(at(other, 'commitmentCount')).toBe(0);
    for (const sum of SUMS) expect(num(at(other, 'totals', sum))).toBe(0);
  });

  it('filters the coverage split by another dimension, and takes an account by its name', async () => {
    const h = await queryApp();
    const byAccount = list(at(await h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy: 'account' }), 'rows'));
    const first = byAccount[0];
    if (first === undefined) throw new Error('expected an account with eligible usage');
    const id = str(at(first, 'entity'));
    await writeFile(join(h.ws.stateDir, 'org-accounts.json'), JSON.stringify({
      orgId: 'o-1',
      syncedAt: '2026-02-20T00:00:00Z',
      accounts: [{ id, name: 'Named Account', ouPath: '/Root', tags: {} }],
    }));
    h.app.state.accountMap = null;
    h.app.state.accountReverseMap = null;
    const filters = { account: ['Named Account'] };
    const byService = list(at(await h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy: 'service', filters }), 'rows'));
    const part = await h.ipc.invoke('query:commitments', { dateRange: FEBRUARY, filters });
    for (const sum of ['usedCost', 'coveredOnDemandCost', 'uncoveredOnDemandCost']) {
      expect(num(at(part, 'totals', sum))).toBeCloseTo(num(at(first, sum)), 6);
      expect(byService.reduce<number>((total, r) => total + num(at(r, sum)), 0)).toBeCloseTo(num(at(first, sum)), 6);
    }
    expect(num(at(first, 'coveredOnDemandCost')) + num(at(first, 'uncoveredOnDemandCost'))).toBeGreaterThan(0);
  });

  it('gives the services a kind of savings plan covers', async () => {
    const h = await queryApp();
    const services = async (plan: string): Promise<string[]> => list(at(await h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy: 'service', plan }), 'rows')).map(r => str(at(r, 'entity')));
    // The plan's own service comes last, for a plan that paid for nothing to stay under the filter.
    expect(await services('compute')).toEqual(['Amazon Elastic Compute Cloud', 'Savings Plans for AWS Compute usage']);
    expect(await services('database')).toEqual([]);
    await expect(h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy: 'service', plan: 'nope' })).rejects.toThrow(/Unknown savings plan kind/);
  });

  it('refuses a filter on a dimension that is not configured', async () => {
    const h = await queryApp();
    await expect(h.ipc.invoke('query:commitments', { dateRange: FEBRUARY, filters: { nope: ['a'] } })).rejects.toThrow(/Unknown dimension/);
    await expect(h.ipc.invoke('query:commitment-coverage', { dateRange: FEBRUARY, groupBy: 'service', filters: { nope: ['a'] } })).rejects.toThrow(/Unknown dimension/);
  });
});
