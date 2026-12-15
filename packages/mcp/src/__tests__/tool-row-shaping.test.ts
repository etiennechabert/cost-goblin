import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { asBucketPath, asDimensionId, asDollars, asProviderName, asTagValue } from '@costgoblin/core';
import type { Budget, CostGoblinConfig, CostScopeConfig, DimensionsConfig } from '@costgoblin/core';
import type { McpContext, RawRow } from '../context.js';
import { getBudgets } from '@costgoblin/plugins/budgets/mcp';
import { getCostOverview } from '../tools/get-cost-overview.js';
import { getFilterValues } from '../tools/get-filter-values.js';
import { getSpendForecast } from '@costgoblin/plugins/forecast/mcp';
import { listDimensions } from '../tools/list-dimensions.js';
import { queryCosts } from '../tools/query-costs.js';
import { queryDailyCosts } from '../tools/query-daily-costs.js';
import { queryEntityDetail } from '../tools/query-entity-detail.js';
import { queryTrends } from '@costgoblin/plugins/trends/mcp';
import { DEFAULT_PLACEHOLDER_PATTERNS } from '@costgoblin/plugins/tags/api';
import { queryMissingTags } from '@costgoblin/plugins/tags/mcp';
import { parseJsonResult, resultText } from './helpers/json-result.js';
import type { JsonResult } from './helpers/json-result.js';

// How each query tool turns the rows DuckDB returns into its result: totals,
// shares, account-name resolution, truncation, weekly bucketing and the
// empty-range / no-data answers. The SQL itself is core's (and covered there);
// here runPreparedQuery returns canned rows so every shaping branch is reachable.

const NOW = Date.UTC(2026, 1, 25, 12);
/** defaultDateRange(NOW): the 30 days ending 2 days (the default lag) before NOW. */
const DEFAULT_RANGE = { start: '2026-01-25', end: '2026-02-23' };
const JAN = { start: '2026-01-01', end: '2026-01-31' };
const UNSYNCED = { start: '2025-06-01', end: '2025-06-30' };

const CONFIG: CostGoblinConfig = {
  providers: [{
    name: asProviderName('aws'), type: 'aws', credentialsProfile: 'default',
    sync: { daily: { bucket: asBucketPath('s3://b/d'), retentionDays: 90 }, intervalMinutes: 60 },
  }],
  defaults: { periodDays: 30, costMetric: 'effective', lagDays: 2 },
};

const DIMENSIONS: DimensionsConfig = {
  builtIn: [
    { name: asDimensionId('account'), label: 'Account', field: 'account_id', displayField: 'account_name' },
    { name: asDimensionId('account_id'), label: 'Account ID', field: 'account_id' },
    { name: asDimensionId('service'), label: 'Service', field: 'service', description: 'Cloud service' },
    { name: asDimensionId('region'), label: 'Region', field: 'region', enabled: false },
  ],
  tags: [
    { tagName: 'team', label: 'Team', concept: 'owner', description: 'Owning team' },
    { tagName: 'env', label: 'Environment', enabled: false },
  ],
};

const COST_SCOPE: CostScopeConfig = { costMetric: 'effective', rules: [] };

interface Harness {
  readonly ctx: McpContext;
  readonly prepared: { readonly sql: string; readonly params: readonly unknown[] }[];
}

let root: string;
let dataDir: string;
let emptyDataDir: string;

function harness(opts: {
  rows?: (sql: string) => RawRow[];
  accountMap?: ReadonlyMap<string, string>;
  dataDir?: string;
} = {}): Harness {
  const prepared: { sql: string; params: readonly unknown[] }[] = [];
  const ctx: McpContext = {
    dataDir: opts.dataDir ?? dataDir,
    stateDir: root,
    // Only computeDataCoverage's latest-day probe goes through runQuery here.
    runQuery: () => Promise.resolve([{ d: '2026-02-20' }]),
    runPreparedQuery: (sql, params) => {
      prepared.push({ sql, params });
      return Promise.resolve(opts.rows?.(sql) ?? []);
    },
    getConfig: () => Promise.resolve(CONFIG),
    getDimensions: () => Promise.resolve(DIMENSIONS),
    getQueryDimensions: () => Promise.resolve(DIMENSIONS),
    getCostScope: () => Promise.resolve(COST_SCOPE),
    getAccountMap: () => Promise.resolve(new Map(opts.accountMap ?? [])),
    getAccountReverseMap: () => Promise.resolve(new Map<string, readonly string[]>()),
    getOrgAccountsPath: () => Promise.resolve(undefined),
    materializedBase: { getSource: () => undefined },
    warmup: () => Promise.resolve(),
    now: () => NOW,
  };
  return { ctx, prepared };
}

function json(result: { content: [{ type: 'text'; text: string }] }): JsonResult {
  return parseJsonResult(resultText(result));
}

function tableRows(result: JsonResult, title: string): readonly Readonly<Record<string, unknown>>[] {
  const table = result.tables.find(t => t.title === title);
  if (table === undefined) throw new Error(`no table "${title}"; have ${JSON.stringify(result.tables.map(t => t.title))}`);
  return table.rows;
}

const emptyRangeNote = (r: { start: string; end: string }): string =>
  `*No data available for the requested range ${r.start} to ${r.end}. See coverage banner above for what is available.*`;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'cg-mcp-shaping-'));
  dataDir = join(root, 'data');
  emptyDataDir = join(root, 'empty');
  // listLocalMonths only needs a .parquet file per month dir; the rows are canned.
  for (const month of ['2026-01', '2026-02']) {
    const dir = join(dataDir, 'aws', 'raw', `daily-${month}`);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'data.parquet'), '');
  }
  await mkdir(emptyDataDir, { recursive: true });
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('every query tool on a range with no synced month', () => {
  it.each([
    ['query_costs', (ctx: McpContext) => queryCosts(ctx, { groupBy: 'service', dateRange: UNSYNCED, format: 'json' }), 'Costs by service (2025-06-01 to 2025-06-30)'],
    ['query_daily_costs', (ctx: McpContext) => queryDailyCosts(ctx, { dateRange: UNSYNCED, format: 'json' }), 'Daily Costs (2025-06-01 to 2025-06-30)'],
    ['query_trends', (ctx: McpContext) => queryTrends(ctx, { groupBy: 'service', dateRange: UNSYNCED, format: 'json' }), 'Cost Trends (2025-06-01 to 2025-06-30)'],
    ['query_entity_detail', (ctx: McpContext) => queryEntityDetail(ctx, { entity: 'EC2', dimension: 'service', dateRange: UNSYNCED, format: 'json' }), 'EC2 (2025-06-01 to 2025-06-30)'],
    ['query_missing_tags', (ctx: McpContext) => queryMissingTags(ctx, { tagDimension: 'tag_team', dateRange: UNSYNCED, format: 'json' }), 'Missing Tags: tag_team (2025-06-01 to 2025-06-30)'],
    ['get_filter_values', (ctx: McpContext) => getFilterValues(ctx, { dimensionId: 'service', dateRange: UNSYNCED, format: 'json' }), 'Service Values (2025-06-01 to 2025-06-30)'],
    ['get_cost_overview', (ctx: McpContext) => getCostOverview(ctx, { dateRange: UNSYNCED, format: 'json' }), 'Cost Overview (2025-06-01 to 2025-06-30)'],
  ])('%s says the range has no data and runs no query', async (_name, run, title) => {
    const { ctx, prepared } = harness();
    const result = json(await run(ctx));
    expect(result.title).toBe(title);
    expect(result.notes).toEqual([emptyRangeNote(UNSYNCED)]);
    expect(result.coverage).toMatchObject({ availableMonths: ['2026-01', '2026-02'], missingInRange: ['2025-06'] });
    expect(prepared).toEqual([]);
  });
});

describe('get_cost_overview', () => {
  it('reports an error when no provider has synced data', async () => {
    const { ctx } = harness({ dataDir: emptyDataDir });
    expect(await getCostOverview(ctx, { dateRange: JAN })).toEqual({
      content: [{ type: 'text', text: 'Error: No data found. Ensure COSTGOBLIN_DATA_DIR points to a directory with synced Parquet data.' }],
      isError: true,
    });
  });

  it('keeps the first row per entity, merges accounts by display name and lists enabled dimensions', async () => {
    const { ctx } = harness({
      accountMap: new Map([['111', 'Prod'], ['222', 'Prod']]),
      // The cost query returns one row per (entity, top service), each with
      // the entity's total: only the first row of an entity is kept.
      rows: (sql) => sql.includes("COALESCE(account_id, '') AS entity")
        ? [{ entity: '111', total_cost: 70 }, { entity: '111', total_cost: 999 }, { entity: '222', total_cost: 30 }, { entity: '333', total_cost: 5 }]
        : [{ entity: 'EC2', total_cost: 60 }, { entity: 'EC2', total_cost: 999 }, { entity: 'S3', total_cost: 40 }],
    });
    const result = json(await getCostOverview(ctx, { format: 'json' }));
    expect(result.title).toBe(`Cost Overview (${DEFAULT_RANGE.start} to ${DEFAULT_RANGE.end})`);
    expect(Object.fromEntries(result.meta)).toEqual({
      'Total Cost': 100,
      'Available Dimensions': 'account, account_id, service, Team',
    });
    expect(tableRows(result, 'Top Services')).toEqual([
      { service: 'EC2', cost: 60, pct: 60 },
      { service: 'S3', cost: 40, pct: 40 },
    ]);
    expect(tableRows(result, 'Top Accounts')).toEqual([
      { account: 'Prod', cost: 100 },
      { account: '333', cost: 5 },
    ]);
  });

  it("counts a NULL entity and a '' one, which read alike, as one row", async () => {
    const { ctx } = harness({
      rows: (sql) => sql.includes("COALESCE(account_id, '') AS entity")
        ? [{ entity: null, total_cost: 3 }, { entity: '', total_cost: 4 }, { entity: '', total_cost: 999 }]
        : [{ entity: 'EC2', total_cost: 13 }, { entity: null, total_cost: 3 }, { entity: '', total_cost: 4 }],
    });
    const result = json(await getCostOverview(ctx, { dateRange: JAN, format: 'json' }));
    expect(result.meta.get('Total Cost')).toBe(20);
    expect(tableRows(result, 'Top Services')).toEqual([
      { service: 'EC2', cost: 13, pct: 65 },
      { service: '', cost: 7, pct: 35 },
    ]);
    expect(tableRows(result, 'Top Accounts')).toEqual([{ account: '', cost: 7 }]);
  });

  it('shows 0% shares for a zero total and drops the accounts table when there are none', async () => {
    const { ctx } = harness({
      rows: (sql) => (sql.includes("COALESCE(account_id, '') AS entity") ? [] : [{ entity: 'EC2', total_cost: 0 }]),
    });
    const result = json(await getCostOverview(ctx, { dateRange: JAN, format: 'json' }));
    expect(result.tables.map(t => t.title)).toEqual(['Top Services']);
    expect(tableRows(result, 'Top Services')).toEqual([{ service: 'EC2', cost: 0, pct: 0 }]);
  });
});

describe('query_entity_detail', () => {
  /** `count` consecutive days from 2026-01-01. */
  function dayRows(count: number, row: (i: number) => Record<string, unknown>): RawRow[] {
    return Array.from({ length: count }, (_, i) => ({
      usage_date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      ...row(i),
    }));
  }

  it('switches to a weekly trend past 31 days and omits the account table for a single account', async () => {
    const { ctx } = harness({
      rows: () => dayRows(40, i => ({ service: i % 2 === 0 ? 'EC2' : 'S3', account_id: '111', cost: 1 })),
    });
    const result = json(await queryEntityDetail(ctx, {
      entity: 'Team A', dimension: 'tag_team', dateRange: { start: '2026-01-01', end: '2026-02-09' }, format: 'json',
    }));
    expect(result.title).toBe('Team A (Team)');
    expect(result.meta.get('Total Cost')).toBe(40);
    expect(result.tables.map(t => t.title)).toEqual(['Service Breakdown', 'Weekly Trend']);
    expect(tableRows(result, 'Service Breakdown')).toEqual([
      { service: 'EC2', cost: 20, pct: 50 },
      { service: 'S3', cost: 20, pct: 50 },
    ]);
    // 2026-01-01 is a Thursday: its week starts Monday 2025-12-29.
    expect(tableRows(result, 'Weekly Trend')).toEqual([
      { week: 'w/2025-12-29', cost: 4 },
      { week: 'w/2026-01-05', cost: 7 },
      { week: 'w/2026-01-12', cost: 7 },
      { week: 'w/2026-01-19', cost: 7 },
      { week: 'w/2026-01-26', cost: 7 },
      { week: 'w/2026-02-02', cost: 7 },
      { week: 'w/2026-02-09', cost: 1 },
    ]);
  });

  it('keeps a daily trend up to 31 days, names accounts, and shows 0% shares for a zero total', async () => {
    const { ctx } = harness({
      accountMap: new Map([['111', 'Prod']]),
      rows: () => [
        { usage_date: '2026-01-02', service: 'EC2', account_id: '111', cost: 0 },
        { usage_date: '2026-01-01', service: 'EC2', account_id: '222', cost: 0 },
        { usage_date: '2026-01-02', service: 'S3', account_id: '222', cost: 0 },
      ],
    });
    const result = json(await queryEntityDetail(ctx, { entity: 'EC2', dimension: 'service', dateRange: JAN, format: 'json' }));
    expect(result.tables.map(t => t.title)).toEqual(['Service Breakdown', 'Account Breakdown', 'Daily Trend']);
    expect(tableRows(result, 'Service Breakdown')).toEqual([
      { service: 'EC2', cost: 0, pct: 0 },
      { service: 'S3', cost: 0, pct: 0 },
    ]);
    expect(tableRows(result, 'Account Breakdown')).toEqual([
      { account: 'Prod', cost: 0, pct: 0 },
      { account: '222', cost: 0, pct: 0 },
    ]);
    expect(tableRows(result, 'Daily Trend')).toEqual([
      { date: '2026-01-01', cost: 0 },
      { date: '2026-01-02', cost: 0 },
    ]);
  });

  it('returns only the totals when the entity has no rows, over the default range', async () => {
    const { ctx, prepared } = harness();
    const result = json(await queryEntityDetail(ctx, { entity: 'nobody', dimension: 'service', format: 'json' }));
    expect(result.tables).toEqual([]);
    expect(Object.fromEntries(result.meta)).toEqual({
      'Period': `${DEFAULT_RANGE.start} to ${DEFAULT_RANGE.end}`,
      'Total Cost': 0,
    });
    expect(prepared[0]?.params).toEqual(expect.arrayContaining([DEFAULT_RANGE.start, DEFAULT_RANGE.end, 'nobody']));
  });
});

describe('query_trends', () => {
  const ROWS: RawRow[] = [
    { entity: '111', current_cost: 150, previous_cost: 100, delta: 50, percent_change: 50 },
    { entity: '222', current_cost: 50, previous_cost: 100, delta: -50, percent_change: -50 },
    // Under the $1 default delta threshold.
    { entity: '333', current_cost: 100.5, previous_cost: 100, delta: 0.5, percent_change: 0.5 },
    // Over the delta threshold, under the 5% default change threshold.
    { entity: '444', current_cost: 2000, previous_cost: 1990, delta: 10, percent_change: 0.5 },
    { entity: '555', current_cost: 300, previous_cost: 100, delta: 200, percent_change: 200 },
  ];

  it.each(['account', 'account_id'])('ranks increases and savings past both thresholds and names accounts (groupBy=%s)', async (groupBy) => {
    const { ctx } = harness({ accountMap: new Map([['111', 'Prod']]), rows: () => ROWS });
    const result = json(await queryTrends(ctx, { groupBy, dateRange: JAN, limit: 1, format: 'json' }));
    expect(result.notes).toEqual([]);
    expect(result.tables.map(t => t.title)).toEqual(['Top Increases ($250 total)', 'Top Savings ($50.00 total)']);
    expect(tableRows(result, 'Top Increases ($250 total)')).toEqual([
      { entity: '555', current: 300, previous: 100, delta: 200, change: 200 },
    ]);
    // limit 1 hides the smaller increase (Prod, +$50) behind a footer.
    expect(result.tables[0]?.footer).toBe('*...and 1 more totaling $50.00*');
    expect(tableRows(result, 'Top Savings ($50.00 total)')).toEqual([
      { entity: '222', current: 50, previous: 100, delta: -50, change: -50 },
    ]);
    expect(result.tables[1]?.footer).toBeUndefined();
  });

  it('does not resolve account names for other dimensions', async () => {
    const { ctx } = harness({ accountMap: new Map([['111', 'Prod']]), rows: () => ROWS });
    const result = json(await queryTrends(ctx, { groupBy: 'service', dateRange: JAN, format: 'json' }));
    expect(result.title).toBe('Cost Trends by Service (2026-01-01 to 2026-01-31)');
    expect(tableRows(result, 'Top Increases ($250 total)').map(r => r['entity'])).toEqual(['555', '111']);
  });

  it('notes when nothing moved enough, over the default range', async () => {
    const { ctx, prepared } = harness({ rows: () => [ROWS[2] ?? {}] });
    const result = json(await queryTrends(ctx, { groupBy: 'service', format: 'json' }));
    expect(result.title).toBe(`Cost Trends by Service (${DEFAULT_RANGE.start} to ${DEFAULT_RANGE.end})`);
    expect(result.tables).toEqual([]);
    expect(result.notes).toEqual(['*No significant increases found.*', '*No significant savings found.*']);
    expect(prepared[0]?.params).toEqual(expect.arrayContaining([DEFAULT_RANGE.start, DEFAULT_RANGE.end, 1]));
  });

  it('applies caller thresholds', async () => {
    const { ctx, prepared } = harness({ rows: () => ROWS });
    const result = json(await queryTrends(ctx, {
      groupBy: 'service', dateRange: JAN, deltaThreshold: 100, percentThreshold: 0, format: 'json',
    }));
    // Only the +$200 change clears a $100 threshold.
    expect(result.tables.map(t => t.title)).toEqual(['Top Increases ($200 total)']);
    expect(result.notes).toEqual(['*No significant savings found.*']);
    expect(prepared[0]?.params).toContain(100);
  });
});

describe('query_missing_tags', () => {
  const LONG_ARN = `arn:aws:s3:::${'x'.repeat(40)}`;
  const RESOURCE_ROWS: RawRow[] = [
    { account_id: '111', account_name: 'raw name', resource_id: 'i-1', service: 'EC2', cost: 50, bucket: 'actionable' },
    { account_id: '', account_name: 'Shared', resource_id: LONG_ARN, service: 'S3', cost: 20, bucket: 'actionable' },
    // Counted, but under the $10 default threshold for the table.
    { account_id: '222', account_name: '', resource_id: 'i-small', service: 'EC2', cost: 5, bucket: 'actionable' },
    { account_id: '333', account_name: '', resource_id: 'tax-1', service: 'Tax', cost: 7, bucket: 'likely-untaggable' },
  ];

  function rows(resources: RawRow[]): (sql: string) => RawRow[] {
    return (sql) => (sql.includes('category_coverage') ? resources : [{ cost: 3 }, { cost: 4.5 }]);
  }

  it('splits actionable from likely-untaggable cost and lists the actionable resources over the threshold', async () => {
    const { ctx } = harness({ accountMap: new Map([['111', 'Prod']]), rows: rows(RESOURCE_ROWS) });
    const result = json(await queryMissingTags(ctx, { tagDimension: 'tag_team', dateRange: JAN, format: 'json' }));
    expect(Object.fromEntries(result.meta)).toEqual({
      'Actionable Resources': 3,
      'Actionable Cost': 75,
      'Likely Untaggable Resources': 1,
      'Likely Untaggable Cost': 7,
      'Non-Resource Cost': 7.5,
      'Placeholder Patterns Treated As Missing': DEFAULT_PLACEHOLDER_PATTERNS.join(', '),
    });
    expect(result.notes).toEqual([]);
    expect(tableRows(result, 'Top Actionable Untagged Resources')).toEqual([
      { account: 'Prod', service: 'EC2', resource: 'i-1', cost: 50 },
      // No account id: the row's own account name; a long id is cut to 37 chars + "...".
      { account: 'Shared', service: 'S3', resource: `${LONG_ARN.slice(0, 37)}...`, cost: 20 },
    ]);
  });

  it('honours minCost and limit', async () => {
    const { ctx } = harness({ rows: rows(RESOURCE_ROWS) });
    const result = json(await queryMissingTags(ctx, { tagDimension: 'tag_team', dateRange: JAN, minCost: 1, limit: 2, format: 'json' }));
    const table = result.tables[0];
    // A $1 threshold lets the $5 resource in; limit 2 then hides it behind the footer.
    expect(table?.rows.map(r => r['resource'])).toEqual(['i-1', `${LONG_ARN.slice(0, 37)}...`]);
    expect(table?.footer).toBe('*...and 1 more totaling $5.00*');
  });

  it('notes when no actionable resource clears the threshold, over the default range', async () => {
    const { ctx } = harness({ rows: rows([RESOURCE_ROWS[3] ?? {}]) });
    const result = json(await queryMissingTags(ctx, { tagDimension: 'tag_team', format: 'json' }));
    expect(result.title).toBe(`Missing Tags: tag_team (${DEFAULT_RANGE.start} to ${DEFAULT_RANGE.end})`);
    expect(result.tables).toEqual([]);
    expect(result.notes).toEqual(['*No actionable untagged resources above the cost threshold.*']);
  });
});

describe('query_costs', () => {
  it('builds per-entity rows with top-service columns, shares and account names', async () => {
    const { ctx } = harness({
      accountMap: new Map([['111', 'Prod']]),
      rows: () => [
        { entity: '111', total_cost: 80, service: 'EC2', service_cost: 60 },
        { entity: '111', total_cost: 80, service: 'S3', service_cost: 20 },
        // No top service for this entity (LEFT JOIN miss): a null service.
        { entity: '222', total_cost: 20, service: null, service_cost: 0 },
        { entity: '333', total_cost: 0, service: '', service_cost: 0 },
      ],
    });
    const result = json(await queryCosts(ctx, { groupBy: 'account', dateRange: JAN, limit: 2, format: 'json' }));
    expect(result.title).toBe('Costs by Account (2026-01-01 to 2026-01-31)');
    expect(result.meta.get('Total')).toBe(100);
    expect(result.tables[0]?.columnKeys).toEqual(['entity', 'cost', 'pct', 'svc_EC2', 'svc_S3']);
    expect(result.tables[0]?.rows).toEqual([
      { entity: 'Prod', cost: 80, pct: 80, svc_EC2: 60, svc_S3: 20 },
      { entity: '222', cost: 20, pct: 20, svc_EC2: 0, svc_S3: 0 },
    ]);
    expect(result.tables[0]?.footer).toBe('*...and 1 more totaling $0.0000*');
  });

  it('shows 0% shares when every entity costs nothing, over the default range', async () => {
    const { ctx, prepared } = harness({ rows: () => [{ entity: 'EC2', total_cost: 0, service: 'EC2', service_cost: 0 }] });
    const result = json(await queryCosts(ctx, { groupBy: 'service', format: 'json' }));
    expect(result.tables[0]?.rows).toEqual([{ entity: 'EC2', cost: 0, pct: 0, svc_EC2: 0 }]);
    expect(prepared[0]?.params).toEqual(expect.arrayContaining([DEFAULT_RANGE.start, DEFAULT_RANGE.end]));
  });
});

describe('query_daily_costs', () => {
  it('defaults to grouping by service over the default (weekly) range', async () => {
    const { ctx } = harness({
      rows: () => [
        { date: '2026-01-26', group_name: 'EC2', cost: 5 },
        { date: '2026-01-27', group_name: 'EC2', cost: 5 },
        { date: '2026-01-27', group_name: 'S3', cost: 2 },
        // A NULL group lands in the '' bucket.
        { date: '2026-02-02', group_name: null, cost: 1 },
      ],
    });
    const result = json(await queryDailyCosts(ctx, { format: 'json' }));
    expect(result.title).toBe(`Weekly Costs by Service (${DEFAULT_RANGE.start} to ${DEFAULT_RANGE.end})`);
    expect(result.tables[0]?.columnKeys).toEqual(['date', 'total', 'grp_EC2', 'grp_S3', 'grp_']);
    expect(result.tables[0]?.rows).toEqual([
      { date: 'w/2026-01-26', total: 12, grp_EC2: 10, grp_S3: 2, grp_: 0 },
      { date: 'w/2026-02-02', total: 1, grp_EC2: 0, grp_S3: 0, grp_: 1 },
    ]);
  });

  it('keeps daily rows for a window of 14 days or less', async () => {
    const { ctx } = harness({
      rows: () => [
        { date: '2026-01-02', group_name: 'EC2', cost: 3 },
        { date: '2026-01-01', group_name: 'EC2', cost: 1 },
        { date: '2026-01-01', group_name: 'EC2', cost: 1 },
      ],
    });
    const result = json(await queryDailyCosts(ctx, { groupBy: 'service', dateRange: { start: '2026-01-01', end: '2026-01-14' }, format: 'json' }));
    expect(result.title).toBe('Daily Costs by Service (2026-01-01 to 2026-01-14)');
    expect(result.tables[0]?.rows).toEqual([
      { date: '2026-01-01', total: 2, grp_EC2: 2 },
      { date: '2026-01-02', total: 3, grp_EC2: 3 },
    ]);
  });
});

describe('get_spend_forecast', () => {
  /** $100 a day (in two service rows) from January 1 through `lastDay` of February. */
  const flatRows = (lastDay: number): RawRow[] => {
    const rows: RawRow[] = [];
    for (let d = new Date('2026-01-01T00:00:00Z'); d <= new Date(Date.UTC(2026, 1, lastDay)); d.setUTCDate(d.getUTCDate() + 1)) {
      const date = d.toISOString().slice(0, 10);
      rows.push({ date, group_name: 'EC2', cost: 60 }, { date, group_name: 'S3', cost: 40 });
    }
    return rows;
  };

  it('forecasts the current month from one read ending at the freshness cutoff', async () => {
    const { ctx, prepared } = harness({ rows: () => flatRows(23) });
    const result = json(await getSpendForecast(ctx, { format: 'json' }));
    expect(result.title).toBe('Spend Forecast (2026-02-01 to 2026-02-28)');
    // 23 days at $100, then 5 days left at the $100 median day.
    expect(Object.fromEntries(result.meta)).toEqual({
      'Data through': '2026-02-23',
      'Spent so far': 2300,
      'Forecast': 2800,
      'Likely low': 2800,
      'Likely high': 2800,
      'Daily run rate': 100,
      'Days left': 5,
    });
    expect(result.notes).toHaveLength(1);
    // Four weeks before the month, and no day past the cutoff.
    expect(prepared).toHaveLength(1);
    expect(prepared[0]?.params).toEqual(expect.arrayContaining(['2026-01-04', '2026-02-23']));
  });

  it('forecasts the month today is in while the freshness cutoff is still in the month before', async () => {
    // February 1: the newest readable day is January 30.
    const { ctx, prepared } = harness({ rows: () => flatRows(1).filter(r => typeof r['date'] === 'string' && r['date'] <= '2026-01-30') });
    const result = json(await getSpendForecast({ ...ctx, now: () => Date.UTC(2026, 1, 1, 12) }, { format: 'json' }));
    expect(result.title).toBe('Spend Forecast (2026-02-01 to 2026-02-28)');
    // Nothing of February is readable yet: 28 days at January's $100 median day.
    expect(Object.fromEntries(result.meta)).toMatchObject({
      'Data through': '2026-01-30',
      'Spent so far': 0,
      'Forecast': 2800,
      'Days left': 28,
    });
    expect(prepared).toHaveLength(1);
    expect(prepared[0]?.params).toEqual(expect.arrayContaining(['2026-01-02', '2026-01-30']));
  });

  it('does not cut the period at the freshness lag, and reads the newest day apart under filters', async () => {
    const { ctx, prepared } = harness({ rows: () => flatRows(23) });
    const result = json(await getSpendForecast(ctx, { dateRange: { start: '2026-02-01', end: '2026-03-31' }, filters: { service: ['EC2'] }, format: 'json' }));
    expect(result.title).toBe('Spend Forecast (2026-02-01 to 2026-03-31)');
    expect(result.meta.get('Days left')).toBe(36);
    expect(result.meta.get('Forecast')).toBe(2300 + 36 * 100);
    expect(prepared).toHaveLength(2);
    expect(prepared[0]?.params).toEqual(expect.arrayContaining(['EC2']));
    expect(prepared[1]?.params).not.toEqual(expect.arrayContaining(['EC2']));
    expect(prepared[1]?.params).toEqual(expect.arrayContaining(['2026-02-10', '2026-02-23']));
  });

  it('reports the actual total of a period that is over', async () => {
    const { ctx } = harness({ rows: () => flatRows(23) });
    const result = json(await getSpendForecast(ctx, { dateRange: JAN, format: 'json' }));
    expect(Object.fromEntries(result.meta)).toEqual({ Total: 3100 });
    expect(result.notes).toEqual(['*The period is over: this is its actual total, not a forecast.*']);
  });

  it('says so when there is nothing to forecast from', async () => {
    const { ctx, prepared } = harness({ dataDir: emptyDataDir });
    const result = json(await getSpendForecast(ctx, { format: 'json' }));
    expect(result.meta.size).toBe(0);
    expect(result.notes).toEqual(['*No billing data to forecast 2026-02-01 to 2026-02-28 from. See coverage banner above for what is available.*']);
    expect(prepared).toEqual([]);
  });

  it.each([
    ['ends before it starts', { start: '2026-02-28', end: '2026-02-01' }],
    ['names a day its month does not have', { start: '2026-02-01', end: '2026-02-30' }],
  ])('refuses a period that %s, rather than report no billing data', async (_case, dateRange) => {
    const { ctx, prepared } = harness({ rows: () => flatRows(23) });
    expect(await getSpendForecast(ctx, { dateRange })).toEqual({
      content: [{ type: 'text', text: `Error: dateRange ${dateRange.start} to ${dateRange.end} is not a period: both days must exist, and the end must not come before the start.` }],
      isError: true,
    });
    expect(prepared).toEqual([]);
  });
});

describe('get_filter_values', () => {
  it('refuses an unknown dimension with a pointer to list_dimensions', async () => {
    const { ctx, prepared } = harness();
    expect(await getFilterValues(ctx, { dimensionId: 'colour', dateRange: JAN })).toEqual({
      content: [{ type: 'text', text: 'Error: Unknown dimension "colour". Use list_dimensions to see available dimensions.' }],
      isError: true,
    });
    expect(prepared).toEqual([]);
  });

  it.each(['account', 'account_id'])('merges %s values that share a display name', async (dimensionId) => {
    const { ctx } = harness({
      accountMap: new Map([['111', 'Prod'], ['222', 'Prod']]),
      rows: () => [{ val: '111', total_cost: 30 }, { val: '333', total_cost: 50 }, { val: '222', total_cost: 30 }],
    });
    const result = json(await getFilterValues(ctx, { dimensionId, dateRange: JAN, format: 'json' }));
    expect(result.tables[0]?.rows).toEqual([
      { value: 'Prod', cost: 60, pct: 54.54545454545454 },
      { value: '333', cost: 50, pct: 45.45454545454545 },
    ]);
    expect(result.meta.get('Distinct Values')).toBe(2);
  });

  it('lists values as returned, with 0% shares for a zero total and a truncation footer, over the default range', async () => {
    const { ctx, prepared } = harness({
      rows: () => [{ val: 'EC2', total_cost: 0 }, { val: 'S3', total_cost: 0 }],
    });
    const result = json(await getFilterValues(ctx, { dimensionId: 'service', limit: 1, format: 'json' }));
    expect(result.title).toBe(`Service Values (${DEFAULT_RANGE.start} to ${DEFAULT_RANGE.end})`);
    expect(result.tables[0]?.rows).toEqual([{ value: 'EC2', cost: 0, pct: 0 }]);
    expect(result.tables[0]?.footer).toBe('*...and 1 more totaling $0.0000*');
    expect(prepared[0]?.params).toEqual([DEFAULT_RANGE.start, DEFAULT_RANGE.end]);
  });
});

describe('list_dimensions', () => {
  it('lists built-in and tag dimensions with their SQL column, type, state and description', async () => {
    const { ctx } = harness();
    const result = json(await listDimensions(ctx, { format: 'json' }));
    const rows = result.tables[0]?.rows ?? [];
    expect(rows.map(r => [r['id'], r['type'], r['enabled'], r['description']])).toEqual([
      ['account', 'built-in', 'yes', ''],
      ['account_id', 'built-in', 'yes', ''],
      ['service', 'built-in', 'yes', 'Cloud service'],
      ['region', 'built-in', 'no', ''],
      ['tag_team', 'tag (owner)', 'yes', 'Owning team'],
      ['tag_env', 'tag', 'no', ''],
    ]);
  });

  it('defaults to markdown when called without params', async () => {
    const { ctx } = harness();
    expect(resultText(await listDimensions(ctx))).toContain('## Available Dimensions');
  });
});

describe('get_budgets', () => {
  /** $100 a day ($60 EC2, $40 S3) from January 1 through February 23; a read
   *  filtered to a service gets that service's rows. */
  const rows = (params: readonly unknown[]): RawRow[] => {
    const out: RawRow[] = [];
    for (let d = new Date('2026-01-01T00:00:00Z'); d <= new Date('2026-02-23T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
      const date = d.toISOString().slice(0, 10);
      if (!params.includes('S3')) out.push({ date, group_name: 'EC2', cost: 60 });
      if (!params.includes('EC2')) out.push({ date, group_name: 'S3', cost: 40 });
    }
    return out;
  };
  const budget = (id: string, monthlyAmount: number, service?: string): Budget => ({
    id,
    name: id,
    monthlyAmount: asDollars(monthlyAmount),
    filters: service === undefined ? {} : { [asDimensionId('service')]: [asTagValue(service)] },
  });
  const withBudgets = (budgets: readonly Budget[]): Harness => {
    const prepared: { sql: string; params: readonly unknown[] }[] = [];
    const base = harness();
    const ctx: McpContext = {
      ...base.ctx,
      runPreparedQuery: (sql, params) => {
        prepared.push({ sql, params });
        return Promise.resolve(rows(params));
      },
      getBudgets: () => Promise.resolve({ budgets }),
    };
    return { ctx, prepared };
  };

  it('lists each budget with its own forecast and where it stands', async () => {
    const { ctx, prepared } = withBudgets([budget('All', 3000), budget('Compute', 1500, 'EC2'), budget('Storage', 1000, 'S3'), budget('Tight', 2000)]);
    const result = json(await getBudgets(ctx, { format: 'json' }));
    expect(result.title).toBe('Budgets (2026-02)');
    // 23 days so far, 5 left: $2,300 + $500 for the bill, $1,380 + $300 for EC2, $920 + $200 for S3.
    expect(tableRows(result, 'Budgets')).toEqual([
      { budget: 'All', scope: 'Whole bill', monthly_budget: 3000, spent: 2300, forecast: 2800, likely_high: 2800, vs_budget: -200, status: 'On track' },
      { budget: 'Compute', scope: 'service: EC2', monthly_budget: 1500, spent: 1380, forecast: 1680, likely_high: 1680, vs_budget: 180, status: 'Forecast over budget' },
      { budget: 'Storage', scope: 'service: S3', monthly_budget: 1000, spent: 920, forecast: 1120, likely_high: 1120, vs_budget: 120, status: 'Forecast over budget' },
      { budget: 'Tight', scope: 'Whole bill', monthly_budget: 2000, spent: 2300, forecast: 2800, likely_high: 2800, vs_budget: 800, status: 'Over budget' },
    ]);
    expect(result.notes).toHaveLength(1);
    // The bill is read once for its two budgets and each service once; the
    // two filtered budgets share one unfiltered probe for the newest day.
    expect(prepared.filter(q => q.params.includes('EC2'))).toHaveLength(1);
    expect(prepared.filter(q => q.params.includes('S3'))).toHaveLength(1);
    expect(prepared.filter(q => !q.params.includes('EC2') && !q.params.includes('S3'))).toHaveLength(2);
  });

  it('reports the actual totals of a month that is over', async () => {
    const { ctx } = withBudgets([budget('All', 3000), budget('Compute', 2000, 'EC2')]);
    const result = json(await getBudgets(ctx, { month: '2026-01', format: 'json' }));
    expect(result.title).toBe('Budgets (2026-01)');
    expect(tableRows(result, 'Budgets')).toEqual([
      { budget: 'All', scope: 'Whole bill', monthly_budget: 3000, spent: 3100, forecast: 3100, likely_high: null, vs_budget: 100, status: 'Over budget' },
      { budget: 'Compute', scope: 'service: EC2', monthly_budget: 2000, spent: 1860, forecast: 1860, likely_high: null, vs_budget: -140, status: 'Within budget' },
    ]);
    expect(result.notes).toEqual(['*The month is over: these are its actual totals, not forecasts.*']);
  });

  it('writes the value of the rows with none as the filters of the other tools take it', async () => {
    const filters = { [asDimensionId('service')]: [asTagValue(''), asTagValue('EC2')] };
    const { ctx } = withBudgets([{ id: 'u', name: 'Unnamed and compute', monthlyAmount: asDollars(3000), filters }]);
    expect(tableRows(json(await getBudgets(ctx, { format: 'json' })), 'Budgets')[0]?.['scope']).toBe('service: "", EC2');
  });

  it("reports a budget that cannot be read on its own row, without the home directory of the error's path", async () => {
    const base = withBudgets([budget('All', 3000), budget('Compute', 1500, 'EC2')]);
    const ctx: McpContext = {
      ...base.ctx,
      runPreparedQuery: (sql, params) => (params.includes('EC2')
        ? Promise.reject(new Error(`IO Error: Cannot open file "${homedir()}/data/aws/raw/daily-2026-02/a.parquet"`))
        : base.ctx.runPreparedQuery(sql, params)),
    };
    const rowsOf = tableRows(json(await getBudgets(ctx, { format: 'json' })), 'Budgets');
    expect(rowsOf[0]).toMatchObject({ budget: 'All', status: 'On track' });
    expect(rowsOf[1]).toEqual({
      budget: 'Compute', scope: 'service: EC2', monthly_budget: 1500, spent: null, forecast: null, likely_high: null, vs_budget: null,
      status: 'Could not be read: IO Error: Cannot open file "~/data/aws/raw/daily-2026-02/a.parquet"',
    });
  });

  it('says so when no budget is set, without a query', async () => {
    const { ctx, prepared } = withBudgets([]);
    const result = json(await getBudgets(ctx, { format: 'json' }));
    expect(result.tables).toEqual([]);
    expect(result.notes).toEqual(['*No budgets are set. Budgets are created on the Budgets page of the app.*']);
    expect(prepared).toEqual([]);
  });

  it('refuses a month that is not one, and a host without budgets', async () => {
    const { ctx } = withBudgets([budget('All', 3000)]);
    await expect(getBudgets(ctx, { month: '2026-13' })).rejects.toThrow('month must be YYYY-MM, got: 2026-13');
    await expect(getBudgets(harness().ctx, {})).rejects.toThrow('Budgets are not available from this host.');
  });
});
