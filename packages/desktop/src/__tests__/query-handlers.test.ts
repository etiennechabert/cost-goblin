import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sqlStringLiteral } from '@costgoblin/core';
import { registerDimensionsHandlers } from '../main/handlers/dimensions.js';
import { registerQueryHandlers } from '../main/handlers/query.js';
import { billGcpInEuros } from './helpers/gcp-euros.js';
import { addStrayRows, STRAY_SERVICE, strayCostByDay } from './helpers/stray-rows.js';
import { at, configYaml, createHarness, FEBRUARY_READABLE_NOW_MS, FIXTURE_AWS_PROVIDER, FIXTURE_GCP_PROVIDER, gcpProviderYaml, list, num, queryStatements, setCostScopeLag, str, type Harness, type HarnessOptions } from './helpers/ipc-harness.js';

/** The dashboard query channels — costs, daily costs, entity detail, trends,
 *  filter values, missing tags and savings — run end to end against a real
 *  (in-process) DuckDB over a copy of the synthetic tree, on the raw path and
 *  on a built rollup. Covers the post-processing the handlers add on top of
 *  the core query builders: account names, org-tree rollup, value merging. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);

const FEBRUARY = { start: '2026-02-01', end: '2026-02-28' };
const NO_DATA = { start: '2025-03-01', end: '2025-03-31' };
const EC2 = 'Amazon Elastic Compute Cloud';
const S3 = 'Amazon Simple Storage Service';

const ORG = JSON.stringify({
  orgId: 'o-1',
  syncedAt: '2026-02-20T00:00:00Z',
  accounts: [
    { id: '100000000001', name: 'Payments', ouPath: '/Root', tags: {} },
    // Two accounts sharing one display name merge into a single row.
    { id: '100000000002', name: 'Shared Name', ouPath: '/Root', tags: {} },
    { id: '100000000003', name: 'Shared Name', ouPath: '/Root', tags: {} },
  ],
});

const harnesses: Harness[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
});

async function queryApp(options: HarnessOptions = { data: 'synthetic' }): Promise<Harness> {
  const h = await createHarness(options);
  registerQueryHandlers(h.app);
  harnesses.push(h);
  return h;
}

async function withOrgNames(h: Harness): Promise<void> {
  await writeFile(join(h.ws.stateDir, 'org-accounts.json'), ORG);
  h.app.state.accountMap = null;
  h.app.state.accountReverseMap = null;
}

function entities(result: unknown, key = 'rows'): string[] {
  return list(at(result, key)).map(r => str(at(r, 'entity')));
}

describe('query plumbing channels', () => {
  it('cancels pending queries, awaits the warmup with a sane timeout, and clears caches', async () => {
    const h = await queryApp({ data: 'none' });
    await h.ipc.invoke('query:cancel-pending');
    expect(h.db.cancelPendingQueries).toHaveBeenCalledTimes(1);
    // A view's cancel is never the one that also stops rollup builds.
    expect(h.db.cancelAllQueries).not.toHaveBeenCalled();
    expect(await h.ipc.invoke('costs:await-base', 'soon')).toBe(false);
    expect(await h.ipc.invoke('costs:await-base', 50)).toBe(false);
    await h.ipc.invoke('cache:clear-all');
    expect(h.db.cancelPendingQueries).toHaveBeenCalledTimes(1);
    expect(h.db.cancelAllQueries).toHaveBeenCalledTimes(1);
  });
});

describe('query:workspace-currency', () => {
  /** A file of `provider`'s February holding one line item billed in `currency`. */
  async function addBilledIn(h: Harness, provider: string, currency: string): Promise<void> {
    const file = join(h.ws.dataDir, provider, 'raw', 'daily-2026-02', `billed-in-${currency}.parquet`);
    await h.db.runQuery(`COPY (SELECT TIMESTAMP '2026-02-10 00:00:00' AS ChargePeriodStart, '${currency}' AS BillingCurrency) TO ${sqlStringLiteral(file)} (FORMAT PARQUET)`);
  }

  it('is the currency the synced files bill in, whichever provider names one', async () => {
    // The synthetic AWS files bill in USD.
    const h = await queryApp();
    expect(await h.ipc.invoke('query:workspace-currency')).toEqual({ kind: 'single', code: 'USD' });
  });

  it('is dollars once a GCP provider syncs files in another currency, which are converted', async () => {
    const h = await queryApp({ config: 'multi', data: 'synthetic' });
    expect(await h.ipc.invoke('query:workspace-currency')).toEqual({ kind: 'single', code: 'USD' });
    await billGcpInEuros(h, 0.5);
    expect(await h.ipc.invoke('query:workspace-currency')).toEqual({
      kind: 'converted',
      code: 'USD',
      from: [{ provider: FIXTURE_GCP_PROVIDER, codes: ['EUR'] }],
    });
    // The hourly reads convert the same providers, decided from the daily files.
    expect((await h.app.getQueryProviders('hourly')).map(p => [p.name, p.convertTo])).toEqual([
      [FIXTURE_AWS_PROVIDER, undefined], [FIXTURE_GCP_PROVIDER, 'USD'],
    ]);
  });

  it('stays mixed when some of the GCP amounts carry no exchange rate, rather than convert around them', async () => {
    const h = await queryApp({ config: 'multi', data: 'synthetic' });
    await billGcpInEuros(h, 0.5);
    // One more file in euros, from an export without the rate column.
    await addBilledIn(h, FIXTURE_GCP_PROVIDER, 'EUR');
    expect(await h.ipc.invoke('query:workspace-currency')).toEqual({
      kind: 'mixed',
      codes: ['EUR', 'USD'],
      providers: [{ provider: FIXTURE_AWS_PROVIDER, codes: ['USD'] }, { provider: FIXTURE_GCP_PROVIDER, codes: ['EUR'] }],
    });
    expect((await h.app.getQueryProviders('daily')).map(p => p.convertTo)).toEqual([undefined, undefined]);
  });

  it('is mixed, provider by provider, when a provider in another currency has no rate to convert it', async () => {
    const h = await queryApp({ config: 'multi', data: 'synthetic' });
    await addBilledIn(h, FIXTURE_AWS_PROVIDER, 'CNY');
    expect(await h.ipc.invoke('query:workspace-currency')).toEqual({
      kind: 'mixed',
      codes: ['CNY', 'USD'],
      // The synthetic GCP files name no currency.
      providers: [{ provider: FIXTURE_AWS_PROVIDER, codes: ['CNY', 'USD'] }],
    });
    expect((await h.app.getQueryProviders('daily')).map(p => p.convertTo)).toEqual([undefined, undefined]);
  });

  it('is unknown before anything is synced', async () => {
    const h = await queryApp({ data: 'none' });
    expect(await h.ipc.invoke('query:workspace-currency')).toEqual({ kind: 'unknown' });
    expect(h.db.statements).toEqual([]);
  });
});

describe('query:costs', () => {
  it('adds a provider billed in another currency in dollars, by the rate in its files', async () => {
    const total = async (h: Harness): Promise<number> =>
      num(at(await h.ipc.invoke('query:costs', { groupBy: 'service', dateRange: FEBRUARY, filters: {} }), 'totalCost'));
    // The synthetic GCP files name no currency: the total as billed.
    const asBilled = await total(await queryApp({ config: 'multi', data: 'synthetic' }));

    // The same GCP amounts read as euros: at 2 dollars to the euro they add
    // twice as many dollars, at 4 four times. So the GCP share is what the
    // first adds, and the second adds three of it.
    const atHalf = await queryApp({ config: 'multi', data: 'synthetic' });
    await billGcpInEuros(atHalf, 0.5);
    const atQuarter = await queryApp({ config: 'multi', data: 'synthetic' });
    await billGcpInEuros(atQuarter, 0.25);
    const gcpShare = await total(atHalf) - asBilled;
    expect(gcpShare).toBeGreaterThan(1);
    expect(await total(atQuarter) - asBilled).toBeCloseTo(3 * gcpShare, 4);
    expect(await atHalf.ipc.invoke('query:workspace-currency')).toMatchObject({ kind: 'converted', code: 'USD' });
  });

  it('ranks entities by cost for the period', async () => {
    const h = await queryApp();
    const result = await h.ipc.invoke('query:costs', { groupBy: 'service', dateRange: FEBRUARY, filters: {} });
    const totals = list(at(result, 'rows')).map(r => num(at(r, 'totalCost')));
    expect(totals.length).toBeGreaterThan(3);
    expect([...totals].sort((a, b) => b - a)).toEqual(totals);
    expect(num(at(result, 'totalCost'))).toBeCloseTo(totals.reduce((a, b) => a + b, 0), 4);
  });

  it('is empty without touching DuckDB when no provider has data in range', async () => {
    const h = await queryApp();
    expect(await h.ipc.invoke('query:costs', { groupBy: 'service', dateRange: NO_DATA, filters: {} })).toEqual({
      rows: [], totalCost: 0, topServices: [], dateRange: NO_DATA,
    });
    expect(queryStatements(h.db)).toEqual([]);
  });

  it('names accounts and merges ids that share a name', async () => {
    const h = await queryApp();
    const byId = await h.ipc.invoke('query:costs', { groupBy: 'account', dateRange: FEBRUARY, filters: {} });
    await withOrgNames(h);
    const byName = await h.ipc.invoke('query:costs', { groupBy: 'account', dateRange: FEBRUARY, filters: {} });
    expect(entities(byName)).toEqual(expect.arrayContaining(['Payments', 'Shared Name']));
    expect(entities(byName)).toHaveLength(entities(byId).length - 1);
    expect(num(at(byName, 'totalCost'))).toBeCloseTo(num(at(byId, 'totalCost')), 4);
  });

  it('rolls an owner dimension up the org tree unless a node is being drilled into', async () => {
    const h = await queryApp();
    const rolled = await h.ipc.invoke('query:costs', { groupBy: 'tag_team', dateRange: FEBRUARY, filters: {} });
    expect(list(at(rolled, 'rows')).some(r => at(r, 'isVirtual') === true)).toBe(true);
    // Drilling into a node scopes to its values, with no rollup on top.
    const drilled = await h.ipc.invoke('query:costs', { groupBy: 'tag_team', dateRange: FEBRUARY, filters: {}, orgNodeValues: ['payments'] });
    expect(entities(drilled)).toEqual(['payments']);

    // No tree configured: the raw owner values, nothing virtual.
    await writeFile(h.ws.orgTreePath, 'tree: []\n');
    h.app.state.orgTree = null;
    const flat = await h.ipc.invoke('query:costs', { groupBy: 'tag_team', dateRange: FEBRUARY, filters: {} });
    expect(list(at(flat, 'rows')).some(r => at(r, 'isVirtual') === true)).toBe(false);
    expect(entities(flat)).toEqual(expect.arrayContaining(['payments', 'platform', 'frontend']));
    expect(num(at(flat, 'totalCost'))).toBeCloseTo(num(at(rolled, 'totalCost')), 4);
  });
});

describe('what a chart falls back to on a GCP-only workspace', () => {
  const ONE_SERVICE = { service: ['Compute Engine'] };

  async function gcpOnlyApp(): Promise<Harness> {
    const h = await queryApp({ config: 'multi', data: 'synthetic' });
    registerDimensionsHandlers(h.app);
    await writeFile(h.ws.configPath, configYaml(gcpProviderYaml(FIXTURE_GCP_PROVIDER)));
    return h;
  }

  it('lists Description and not the dimensions a GCP export cannot fill, and refuses those', async () => {
    const h = await gcpOnlyApp();

    const names = list(at(await h.ipc.invoke('dimensions:get-config'), 'builtIn')).map(d => str(at(d, 'name')));
    expect(names).toContain('description');
    expect(names).not.toContain('service_category');
    expect(names).not.toContain('sku_meter');

    await expect(h.ipc.invoke('query:costs', { groupBy: 'service_category', dateRange: FEBRUARY, filters: ONE_SERVICE })).rejects.toThrow(/service_category/);
  });

  it('splits one service by Description, for the same total', async () => {
    const h = await gcpOnlyApp();

    const service = await h.ipc.invoke('query:costs', { groupBy: 'service', dateRange: FEBRUARY, filters: ONE_SERVICE });
    expect(entities(service)).toEqual(['Compute Engine']);

    const split = await h.ipc.invoke('query:costs', { groupBy: 'description', dateRange: FEBRUARY, filters: ONE_SERVICE });
    expect(entities(split).length).toBeGreaterThan(1);
    expect(num(at(split, 'totalCost'))).toBeCloseTo(num(at(service, 'totalCost')), 4);

    const daily = await h.ipc.invoke('query:daily-costs', { groupBy: 'description', dateRange: FEBRUARY, filters: ONE_SERVICE });
    expect(list(at(daily, 'groups')).length).toBeGreaterThan(1);
  });

  it('filters on a Description while the dimension is off', async () => {
    const h = await gcpOnlyApp();

    const split = await h.ipc.invoke('query:costs', { groupBy: 'description', dateRange: FEBRUARY, filters: ONE_SERVICE });
    const description = at(list(at(split, 'rows'))[0], 'entity');
    const filtered = await h.ipc.invoke('query:costs', { groupBy: 'description', dateRange: FEBRUARY, filters: { ...ONE_SERVICE, description: [str(description)] } });

    expect(entities(filtered)).toEqual([str(description)]);
  });
});

describe('query:daily-costs', () => {
  it('builds one entry per day with a per-group breakdown', async () => {
    const h = await queryApp({ data: 'synthetic', now: () => FEBRUARY_READABLE_NOW_MS });
    const result = await h.ipc.invoke('query:daily-costs', { groupBy: 'service', dateRange: FEBRUARY, filters: {} });
    const days = list(at(result, 'days'));
    expect(days).toHaveLength(28);
    expect(at(days[0], 'date')).toBe('2026-02-01');
    const day = days[0];
    const breakdown = at(day, 'breakdown');
    const parts = Object.values(typeof breakdown === 'object' && breakdown !== null ? breakdown : {}).map(Number);
    expect(num(at(day, 'total'))).toBeCloseTo(parts.reduce((a, b) => a + b, 0), 6);
    expect(list(at(result, 'groups'))).toContain(EC2);
    expect(num(at(result, 'totalCost'))).toBeCloseTo(days.reduce<number>((n, d) => n + num(at(d, 'total')), 0), 4);
  });

  it('is empty when no provider has data in range', async () => {
    const h = await queryApp();
    expect(await h.ipc.invoke('query:daily-costs', { groupBy: 'service', dateRange: NO_DATA, filters: {} })).toEqual({ days: [], groups: [], totalCost: 0 });
  });
});

describe('query:forecast', () => {
  const MID_FEBRUARY_NOW_MS = Date.parse('2026-02-16T12:00:00Z'); // lag 2: data through February 14
  const dayTotals = async (h: Harness, dateRange: { start: string; end: string }, filters: Record<string, string[]> = {}): Promise<number[]> =>
    list(at(await h.ipc.invoke('query:daily-costs', { groupBy: 'service', dateRange, filters }), 'days')).map(d => num(at(d, 'total')));
  const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);
  const median = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

  it('projects the month from the spend so far and the median day of the last week', async () => {
    const h = await queryApp({ data: 'synthetic', now: () => MID_FEBRUARY_NOW_MS });
    const result = await h.ipc.invoke('query:forecast', { dateRange: FEBRUARY, filters: {} });
    const soFar = await dayTotals(h, { start: '2026-02-01', end: '2026-02-14' });
    const lastWeek = await dayTotals(h, { start: '2026-02-08', end: '2026-02-14' });
    expect(soFar).toHaveLength(14);
    expect(at(result, 'asOf')).toBe('2026-02-14');
    const forecast = at(result, 'forecast');
    expect(forecast).toMatchObject({ status: 'projected', elapsedDays: 14, remainingDays: 14, basisDays: 7 });
    expect(num(at(forecast, 'actual'))).toBeCloseTo(sum(soFar), 6);
    expect(num(at(forecast, 'dailyRate'))).toBeCloseTo(median(lastWeek), 6);
    expect(num(at(forecast, 'total'))).toBeCloseTo(sum(soFar) + 14 * median(lastWeek), 6);
    expect(num(at(forecast, 'low'))).toBeLessThanOrEqual(num(at(forecast, 'total')));
    expect(num(at(forecast, 'high'))).toBeGreaterThanOrEqual(num(at(forecast, 'total')));
  });

  it('forecasts a filtered scope from its own days, as of the newest day of the whole workspace', async () => {
    const h = await queryApp({ data: 'synthetic', now: () => MID_FEBRUARY_NOW_MS });
    const result = await h.ipc.invoke('query:forecast', { dateRange: FEBRUARY, filters: { service: [EC2] } });
    const soFar = await dayTotals(h, { start: '2026-02-01', end: '2026-02-14' }, { service: [EC2] });
    expect(at(result, 'asOf')).toBe('2026-02-14');
    expect(num(at(at(result, 'forecast'), 'actual'))).toBeCloseTo(sum(soFar), 6);
    expect(num(at(at(result, 'forecast'), 'actual'))).toBeLessThan(sum(await dayTotals(h, { start: '2026-02-01', end: '2026-02-14' })));
  });

  it('reports the total of a month that is over', async () => {
    const h = await queryApp({ data: 'synthetic', now: () => FEBRUARY_READABLE_NOW_MS });
    const result = await h.ipc.invoke('query:forecast', { dateRange: FEBRUARY, filters: {} });
    expect(at(result, 'asOf')).toBe('2026-02-28');
    expect(at(at(result, 'forecast'), 'status')).toBe('complete');
    expect(num(at(at(result, 'forecast'), 'actual'))).toBeCloseTo(sum(await dayTotals(h, FEBRUARY)), 6);
  });

  it('stops at the freshness lag', async () => {
    const h = await queryApp({ data: 'synthetic', now: () => FEBRUARY_READABLE_NOW_MS });
    await setCostScopeLag(h.ws, 7);
    const result = await h.ipc.invoke('query:forecast', { dateRange: FEBRUARY, filters: {} });
    expect(at(result, 'asOf')).toBe('2026-02-23');
    expect(at(result, 'forecast')).toMatchObject({ status: 'projected', elapsedDays: 23, remainingDays: 5 });
  });

  it('has no forecast for a period with no data, or for a period that is not a day range', async () => {
    const h = await queryApp({ data: 'synthetic', now: () => FEBRUARY_READABLE_NOW_MS });
    expect(at(await h.ipc.invoke('query:forecast', { dateRange: NO_DATA, filters: {} }), 'forecast')).toEqual({ status: 'no-data' });
    const before = queryStatements(h.db).length;
    expect(await h.ipc.invoke('query:forecast', { dateRange: { start: '2026-02-01', end: "2026-02-28' OR 1=1" }, filters: {} }))
      .toEqual({ asOf: null, forecast: { status: 'no-data' } });
    // Nor for a payload that is not a forecast request at all.
    for (const payload of [undefined, 'february', { dateRange: 'february' }, { dateRange: { start: 20260201, end: 20260228 } }, { dateRange: FEBRUARY, filters: { service: EC2 } }, { dateRange: FEBRUARY, filters: [EC2] }]) {
      expect(await h.ipc.invoke('query:forecast', payload)).toEqual({ asOf: null, forecast: { status: 'no-data' } });
    }
    expect(queryStatements(h.db)).toHaveLength(before);
  });
});

// A billing period's files hold days of other months (see period-days.ts in
// core). Every range reads each period holding one of its days, from raw
// Parquet and from the rollup alike, so a day costs the same on both paths
// and whatever range asks for it.
describe('days filed under another month than their own', () => {
  const RANGES = [
    { start: '2025-12-01', end: '2025-12-31' }, // no file of its own
    { start: '2026-01-01', end: '2026-01-31' },
    { start: '2026-02-01', end: '2026-02-28' },
    { start: '2026-01-15', end: '2026-01-15' }, // one day, filed under February
    { start: '2025-12-15', end: '2026-02-20' },
  ];
  const dayTotals = (result: unknown): [string, number][] => list(at(result, 'days')).map(d => [str(at(d, 'date')), num(at(d, 'total'))]);
  const readsRollup = (sql: string): boolean => sql.includes('/rollup/daily-');

  async function ask(h: Harness): Promise<{ all: [string, number][]; strays: [string, number][]; costs: unknown; trends: unknown; values: unknown }[]> {
    const answers = [];
    for (const dateRange of RANGES) {
      answers.push({
        all: dayTotals(await h.ipc.invoke('query:daily-costs', { groupBy: 'service', dateRange, filters: {} })),
        strays: dayTotals(await h.ipc.invoke('query:daily-costs', { groupBy: 'service', dateRange, filters: { service: [STRAY_SERVICE] } })),
        costs: await h.ipc.invoke('query:costs', { groupBy: 'service', dateRange, filters: { service: [STRAY_SERVICE] } }),
        trends: await h.ipc.invoke('query:trends', { groupBy: 'service', dateRange, filters: { service: [STRAY_SERVICE] }, deltaThreshold: 0, percentThreshold: 0 }),
        values: await h.ipc.invoke('query:filter-values', 'service', { service: [STRAY_SERVICE] }, dateRange),
      });
    }
    return answers;
  }

  it('costs them the same from raw Parquet and from the rollup, whatever range asks', async () => {
    const h = await queryApp({ data: 'synthetic', rollupBuilds: true, now: () => FEBRUARY_READABLE_NOW_MS });
    await addStrayRows(h);

    const raw = await ask(h);
    expect(queryStatements(h.db).some(readsRollup)).toBe(false);

    h.app.warmupBase();
    await h.app.awaitWarmup(10_000);
    await h.app.awaitResourceRollup();
    expect([...h.app.rollupStore.getValidPeriods()].sort((a, b) => a.localeCompare(b))).toEqual(['2026-01', '2026-02']);
    const built = queryStatements(h.db).length;
    const rolled = await ask(h);
    const asked = queryStatements(h.db).slice(built);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter(sql => !readsRollup(sql))).toEqual([]);

    RANGES.forEach((dateRange, i) => {
      const fromRaw = raw[i];
      const fromRollup = rolled[i];
      // What the rows written say, read from no file.
      const expected = Object.entries(strayCostByDay(dateRange)).sort(([a], [b]) => a.localeCompare(b));
      expect(fromRaw?.strays).toEqual(expected);
      expect(fromRollup?.strays).toEqual(expected);
      expect(fromRollup?.costs).toEqual(fromRaw?.costs);
      expect(fromRollup?.trends).toEqual(fromRaw?.trends);
      expect(fromRollup?.values).toEqual(fromRaw?.values);
      // Every service: the same days, and the same total on each.
      expect(fromRollup?.all.map(([day]) => day)).toEqual(fromRaw?.all.map(([day]) => day));
      fromRollup?.all.forEach(([, total], d) => { expect(total).toBeCloseTo(fromRaw?.all[d]?.[1] ?? Number.NaN, 6); });
    });

    // December has no file: both of its neighbours hold a row of its 30th.
    expect(raw[0]?.all).toEqual([['2025-12-30', 17]]);
    expect(at(raw[0]?.costs, 'rows')).toEqual([{ entity: STRAY_SERVICE, totalCost: 17, serviceCosts: { [STRAY_SERVICE]: 17 } }]);
    // The day filed under February costs the same asked alone and within a longer range.
    expect(raw[3]?.strays).toEqual([['2026-01-15', 4]]);
    expect(raw[4]?.strays).toContainEqual(['2026-01-15', 4]);
  });
});

describe('query:entity-detail', () => {
  it('details one entity with account names resolved', async () => {
    const h = await queryApp();
    await withOrgNames(h);
    const result = await h.ipc.invoke('query:entity-detail', { entity: EC2, dimension: 'service', dateRange: FEBRUARY, filters: {} });
    expect(at(result, 'entity')).toBe(EC2);
    expect(num(at(result, 'totalCost'))).toBeGreaterThan(0);
    expect(list(at(result, 'dailyCosts')).length).toBeGreaterThan(0);
    const accounts = list(at(result, 'byAccount')).map(a => str(at(a, 'name')));
    expect(accounts).toEqual(expect.arrayContaining(['Payments']));
  });

  it('is zero-filled when no provider has data in range', async () => {
    const h = await queryApp();
    expect(await h.ipc.invoke('query:entity-detail', { entity: EC2, dimension: 'service', dateRange: NO_DATA, filters: {} })).toEqual({
      entity: EC2, totalCost: 0, previousCost: 0, percentChange: 0, dailyCosts: [], byAccount: [], byService: [], bySubEntity: [],
    });
  });
});

// One power of two per row, so each figure names the rows it counts.
const NO_VALUE_ROWS = { emptyTag: 8, untagged: 4, tagged: 1 } as const;

/** January line items whose environment tag is empty, missing, and set. */
async function writeEnvironmentRows(h: Harness): Promise<void> {
  const dir = join(h.ws.dataDir, FIXTURE_AWS_PROVIDER, 'raw', 'daily-2026-01');
  await mkdir(dir, { recursive: true });
  const row = (service: string, cost: number, tags: string): string =>
    `(TIMESTAMP '2026-01-05 00:00:00', '111', 'Acct', 'eu-west-1', '${service}', 'x', 'Compute', 'usage',
      1.0, ${String(cost)}::DOUBLE, ${String(cost)}::DOUBLE, 'arn:res', ${String(cost)}::DOUBLE,
      'Usage', 'Standard', '', 'Op', 'Meter', ${tags})`;
  await h.db.runQuery(`
    COPY (
      SELECT * FROM (VALUES
        ${row(EC2, NO_VALUE_ROWS.emptyTag, "MAP {'environment': ''}")},
        ${row(S3, NO_VALUE_ROWS.untagged, "MAP {'team': 'payments'}")},
        ${row(EC2, NO_VALUE_ROWS.tagged, "MAP {'environment': 'prod'}")}
      ) AS t(ChargePeriodStart, SubAccountId, SubAccountName, RegionId,
             ServiceName, x_ServiceCode, ServiceCategory, ChargeDescription,
             ConsumedQuantity, ListCost, BilledCost, ResourceId, EffectiveCost,
             ChargeCategory, PricingCategory, CommitmentDiscountStatus,
             x_Operation, SkuMeter, Tags)
    ) TO ${sqlStringLiteral(join(dir, 'data.parquet'))} (FORMAT PARQUET)
  `);
}

// The rows read a missing tag as '', the value of the group a filter on ''
// keeps, so an untagged group and an empty-valued one are one row.
describe('a tag group-by with rows that have no value', () => {
  const JANUARY = { start: '2026-01-01', end: '2026-01-31' };
  const NO_VALUE = NO_VALUE_ROWS.emptyTag + NO_VALUE_ROWS.untagged;

  it("query:costs totals them as one '' row, with the services of each", async () => {
    const h = await queryApp({ data: 'none' });
    await writeEnvironmentRows(h);
    const result = await h.ipc.invoke('query:costs', { groupBy: 'tag_environment', dateRange: JANUARY, filters: {} });
    expect(num(at(result, 'totalCost'))).toBe(NO_VALUE + NO_VALUE_ROWS.tagged);
    expect(list(at(result, 'rows')).map(r => ({ entity: str(at(r, 'entity')), totalCost: num(at(r, 'totalCost')), serviceCosts: at(r, 'serviceCosts') }))).toEqual([
      { entity: '', totalCost: NO_VALUE, serviceCosts: { [EC2]: NO_VALUE_ROWS.emptyTag, [S3]: NO_VALUE_ROWS.untagged } },
      { entity: 'production', totalCost: NO_VALUE_ROWS.tagged, serviceCosts: { [EC2]: NO_VALUE_ROWS.tagged } },
    ]);
  });

  it("query:trends compares them as one '' row", async () => {
    const h = await queryApp({ data: 'none' });
    await writeEnvironmentRows(h);
    const result = await h.ipc.invoke('query:trends', { groupBy: 'tag_environment', dateRange: JANUARY, filters: {}, deltaThreshold: 0, percentThreshold: 0 });
    expect(list(at(result, 'increases')).map(r => [str(at(r, 'entity')), num(at(r, 'currentCost'))])).toEqual([
      ['', NO_VALUE],
      ['production', NO_VALUE_ROWS.tagged],
    ]);
  });
});

describe('query:trends', () => {
  it('compares the period with the one before, honouring filters', async () => {
    const h = await queryApp();
    const all = await h.ipc.invoke('query:trends', { groupBy: 'service', dateRange: FEBRUARY, filters: {}, deltaThreshold: 0, percentThreshold: 0 });
    const filtered = await h.ipc.invoke('query:trends', { groupBy: 'service', dateRange: FEBRUARY, filters: { service: [EC2] }, deltaThreshold: 0, percentThreshold: 0 });
    const named = [...entities(filtered, 'increases'), ...entities(filtered, 'savings')];
    // Non-empty first: `every` on an empty list would pass whatever the filter did.
    expect(named).toContain(EC2);
    expect(named.every(e => e === EC2)).toBe(true);
    expect([...entities(all, 'increases'), ...entities(all, 'savings')].length).toBeGreaterThan(named.length);
  });
});

describe('query:filter-values', () => {
  it('lists a dimension\'s values by cost, narrowed by the other active filters', async () => {
    const h = await queryApp();
    const all = await h.ipc.invoke('query:filter-values', 'service', {}, FEBRUARY);
    expect(list(all).map(v => at(v, 'value'))).toContain(EC2);
    const one = list(await h.ipc.invoke('query:filter-values', 'service', { region: ['eu-central-1'] }, FEBRUARY));
    const two = list(await h.ipc.invoke('query:filter-values', 'service', { region: ['eu-central-1', 'us-east-1'], service: [] }, FEBRUARY));
    const total = (values: readonly unknown[]): number => values.reduce<number>((n, v) => n + num(at(v, 'count')), 0);
    expect(total(one)).toBeLessThan(total(two));
    expect(total(two)).toBeLessThan(total(list(all)));
    expect(at(one[0], 'label')).toBe(at(one[0], 'value'));
  });

  it("costs each value in the cost scope's metric from raw Parquet, as the rollup does", async () => {
    // The fixture's scope is `effective`, and its commitment-covered usage is
    // billed at 0: a value costed as billed would not be what a query on it
    // returns. Suggest budgets reads a value's month from here.
    const h = await queryApp();
    const values = list(await h.ipc.invoke('query:filter-values', 'service', {}, FEBRUARY));
    expect(queryStatements(h.db).some(sql => sql.includes('/rollup/daily-'))).toBe(false);
    for (const service of [EC2, S3]) {
      const daily = await h.ipc.invoke('query:daily-costs', { groupBy: 'service', dateRange: FEBRUARY, filters: { service: [service] } });
      const value = values.find(v => at(v, 'value') === service);
      expect(num(at(value, 'count'))).toBeCloseTo(num(at(daily, 'totalCost')), 6);
    }
  });

  it('lists nothing, without a query, for a range no period holds a day of', async () => {
    const h = await queryApp();
    expect(await h.ipc.invoke('query:filter-values', 'service', {}, NO_DATA)).toEqual([]);
    expect(await h.ipc.invoke('query:filter-values', 'service', {}, NO_DATA, { bypassCostScope: true })).toEqual([]);
    expect(queryStatements(h.db)).toEqual([]);
  });

  it('resolves an account-name filter to every id carrying it, and names account values', async () => {
    const h = await queryApp();
    await withOrgNames(h);
    const byName = list(await h.ipc.invoke('query:filter-values', 'service', { account: ['Shared Name'] }, FEBRUARY));
    const byIds = list(await h.ipc.invoke('query:filter-values', 'service', { account: ['100000000002', '100000000003'] }, FEBRUARY));
    expect(byName).toEqual(byIds);
    const accounts = list(await h.ipc.invoke('query:filter-values', 'account', {}, FEBRUARY)).map(v => at(v, 'value'));
    expect(accounts).toEqual(expect.arrayContaining(['Payments', 'Shared Name']));
    expect(accounts.filter(a => a === 'Shared Name')).toHaveLength(1);
  });

  it('applies the cost scope unless bypassed, and spans all months without a date range', async () => {
    const h = await queryApp();
    await writeFile(h.ws.costScopePath, [
      'costMetric: billed',
      'rules:',
      '  - id: no-ec2',
      '    name: No EC2',
      '    enabled: true',
      '    conditions:',
      '      - dimensionId: service',
      '        values:',
      `          - ${EC2}`,
      '',
    ].join('\n'));
    const scoped = list(await h.ipc.invoke('query:filter-values', 'service', {}, FEBRUARY)).map(v => at(v, 'value'));
    expect(scoped).not.toContain(EC2);
    const bypassed = list(await h.ipc.invoke('query:filter-values', 'service', {}, FEBRUARY, { bypassCostScope: true })).map(v => at(v, 'value'));
    expect(bypassed).toContain(EC2);
    const allTime = list(await h.ipc.invoke('query:filter-values', 'service', {}, undefined, { bypassCostScope: true }, 'filter-bar'));
    const feb = list(await h.ipc.invoke('query:filter-values', 'service', {}, FEBRUARY, { bypassCostScope: true }));
    expect(allTime.reduce<number>((n, v) => n + num(at(v, 'count')), 0)).toBeGreaterThan(feb.reduce<number>((n, v) => n + num(at(v, 'count')), 0));
  });

  it('returns nothing without data, and refuses an unknown dimension', async () => {
    const empty = await queryApp({ data: 'none' });
    expect(await empty.ipc.invoke('query:filter-values', 'service', {})).toEqual([]);
    const h = await queryApp();
    // Refused by the dimension allow-list, before any SQL is built: a DuckDB
    // parse error would satisfy a bare toThrow() too.
    await expect(h.ipc.invoke('query:filter-values', 'service; DROP TABLE x', {}, FEBRUARY)).rejects.toThrow('Unknown dimension "service; DROP TABLE x"');
  });

  it('reads from the rollup once it is built for the period', async () => {
    const h = await queryApp({ data: 'synthetic', rollupBuilds: true });
    h.app.warmupBase();
    await h.app.awaitWarmup(10_000);
    await vi.waitFor(() => { expect(h.app.rollupStore.getStatus().state).toBe('ready'); }, { timeout: 15_000 });
    // The resource rollup builds after it: its statements would be the last ones.
    await h.app.awaitResourceRollup();
    const values = list(await h.ipc.invoke('query:filter-values', 'service', { region: ['eu-central-1'] }, FEBRUARY));
    expect(values.length).toBeGreaterThan(0);
    const last = h.app.queryLog.getEntries().at(-1);
    expect(last?.materialized).toBe(true);
    expect(h.db.statements.at(-1)).toContain('rollup.parquet');
  });
});

// FIXTURE_NOW_MS is 2026-03-01: a 7-day lag leaves Feb 22 as the newest day.
describe('the cost scope freshness lag', () => {
  const LAGGED = { start: '2026-02-01', end: '2026-02-22' };
  const WITHIN_LAG = { start: '2026-02-25', end: '2026-02-28' };

  async function laggedApp(): Promise<Harness> {
    const h = await queryApp();
    await setCostScopeLag(h.ws, 7);
    return h;
  }

  it('caps costs at the newest day the lag allows, and reports the range read', async () => {
    const h = await laggedApp();
    const capped = await h.ipc.invoke('query:costs', { groupBy: 'service', dateRange: FEBRUARY, filters: {} });
    const explicit = await h.ipc.invoke('query:costs', { groupBy: 'service', dateRange: LAGGED, filters: {} });
    expect(at(capped, 'dateRange')).toEqual(LAGGED);
    expect(num(at(capped, 'totalCost'))).toBeGreaterThan(0);
    expect(num(at(capped, 'totalCost'))).toBeCloseTo(num(at(explicit, 'totalCost')), 6);
  });

  it('stops daily costs at the cutoff', async () => {
    const h = await laggedApp();
    const days = list(at(await h.ipc.invoke('query:daily-costs', { groupBy: 'service', dateRange: FEBRUARY, filters: {} }), 'days'));
    expect(days).toHaveLength(22);
    expect(at(days.at(-1), 'date')).toBe('2026-02-22');
  });

  it('compares trends and entity detail over the capped period', async () => {
    const h = await laggedApp();
    const trend = { groupBy: 'service', filters: {}, deltaThreshold: 0, percentThreshold: 0 };
    expect(await h.ipc.invoke('query:trends', { ...trend, dateRange: FEBRUARY }))
      .toEqual(await h.ipc.invoke('query:trends', { ...trend, dateRange: LAGGED }));
    const detail = { entity: EC2, dimension: 'service', filters: {} };
    expect(await h.ipc.invoke('query:entity-detail', { ...detail, dateRange: FEBRUARY }))
      .toEqual(await h.ipc.invoke('query:entity-detail', { ...detail, dateRange: LAGGED }));
  });

  it('answers a range entirely within the lag with nothing, without querying', async () => {
    const h = await laggedApp();
    const before = queryStatements(h.db).length;
    expect(await h.ipc.invoke('query:costs', { groupBy: 'service', dateRange: WITHIN_LAG, filters: {} })).toEqual({
      rows: [], totalCost: 0, topServices: [], dateRange: WITHIN_LAG,
    });
    expect(await h.ipc.invoke('query:daily-costs', { groupBy: 'service', dateRange: WITHIN_LAG, filters: {} })).toEqual({ days: [], groups: [], totalCost: 0 });
    expect(await h.ipc.invoke('query:trends', { groupBy: 'service', dateRange: WITHIN_LAG, filters: {}, deltaThreshold: 0, percentThreshold: 0 }))
      .toEqual({ increases: [], savings: [], totalIncrease: 0, totalSavings: 0 });
    expect(await h.ipc.invoke('query:entity-detail', { entity: EC2, dimension: 'service', dateRange: WITHIN_LAG, filters: {} }))
      .toMatchObject({ totalCost: 0, dailyCosts: [], byService: [] });
    expect(await h.ipc.invoke('query:missing-tags', { dateRange: WITHIN_LAG, filters: {}, minCost: 0, tagDimension: 'tag_team' }))
      .toMatchObject({ rows: [], totalRows: 0, nonResourceRows: [] });
    expect(await h.ipc.invoke('query:filter-values', 'service', {}, WITHIN_LAG)).toEqual([]);
    // The dimension allow-list still runs first.
    await expect(h.ipc.invoke('query:filter-values', 'service; DROP TABLE x', {}, WITHIN_LAG)).rejects.toThrow('Unknown dimension "service; DROP TABLE x"');
    expect(queryStatements(h.db)).toHaveLength(before);
  });

  it('leaves the newest days to filter values that bypass the cost scope', async () => {
    const h = await laggedApp();
    expect(list(await h.ipc.invoke('query:filter-values', 'service', {}, WITHIN_LAG, { bypassCostScope: true })).length).toBeGreaterThan(0);
    // Without a range, the scoped values still stop at the cutoff.
    const total = (values: unknown): number => list(values).reduce<number>((n, v) => n + num(at(v, 'count')), 0);
    const scopedAllTime = await h.ipc.invoke('query:filter-values', 'service', {});
    const upToCutoff = await h.ipc.invoke('query:filter-values', 'service', {}, { start: '2025-01-01', end: '2026-02-22' });
    expect(total(scopedAllTime)).toBeCloseTo(total(upToCutoff), 4);
  });
});

describe('query:missing-tags and query:savings', () => {
  it('missing tags are empty without data in range', async () => {
    const h = await queryApp();
    expect(await h.ipc.invoke('query:missing-tags', { dateRange: NO_DATA, filters: {}, minCost: 0, tagDimension: 'tag_team' })).toMatchObject({
      rows: [], totalRows: 0, actionableCount: 0, nonResourceRows: [],
    });
  });

  it('savings are empty while no provider has cost-optimization data', async () => {
    const h = await queryApp({ data: 'none' });
    expect(await h.ipc.invoke('query:savings')).toEqual({ recommendations: [], totalMonthlySavings: 0, snapshots: [], unreadSnapshots: [], currency: { kind: 'unknown' } });
  });
});
