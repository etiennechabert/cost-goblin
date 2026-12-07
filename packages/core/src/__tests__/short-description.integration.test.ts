import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DuckDBInstance } from '@duckdb/node-api';
import type { DuckDBConnection } from '@duckdb/node-api';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCostQuery,
  buildDimCardinalityQuery,
  buildGrainProbeQuery,
  buildRollupPartitionQuery,
  buildSource,
  buildTrendQuery,
  sqlStringLiteral,
} from '../query/builder.js';
import type { ProviderSourceBranch, ProviderSourceSpec, QueryContextOptions } from '../query/builder.js';
import { awsShortDescriptionSql, cutShortDescriptionSql, namesShortDescription, shortDescriptionSource } from '../query/short-description.js';
import { shortDescriptionLength } from '../config/short-description-length.js';
import type { DimensionsConfig } from '../types/config.js';
import type { CostScopeConfig } from '../types/cost-scope.js';
import type { FilterMap } from '../types/query.js';
import { asDateString, asDimensionId, asDollars, asProviderName, asTagValue } from '../types/branded.js';
import { writeAwsUsageRows } from './helpers/filed-rows.js';
import { queryAll, runPrepared } from './helpers/duckdb-rows.js';

/**
 * Layer 2: the `short_description` source column.
 *
 * AWS's ChargeDescription is a sentence per price, region and reservation;
 * the short description is that sentence without those parts. Every
 * description here is in the shape AWS writes, with made-up prices and ids.
 */

const PERIOD = '2026-03';
const AWS = asProviderName('aws-main');
const AWS_2 = asProviderName('aws-second');
const GCP = asProviderName('gcp-main');

const SHORT = asDimensionId('short_description');
const dimensions: DimensionsConfig = {
  builtIn: [
    { name: asDimensionId('service'), label: 'Service', field: 'service' },
    { name: asDimensionId('description'), label: 'Description', field: 'description', enabled: false },
    { name: SHORT, label: 'Short Description', field: 'short_description', enabled: false },
  ],
  tags: [],
};

const NAT_EU = '$0.048 per GB Data Processed by NAT Gateways';
const NAT_US = '$0.045 per GB Data Processed by NAT Gateways';
const SPOT_ZONE_2 = 'r6id.16xlarge Linux/UNIX Spot Instance-hour in EU (Ireland) in VPC Zone #2';
const SPOT_ZONE_4 = 'r6id.16xlarge Linux/UNIX Spot Instance-hour in EU (Ireland) in VPC Zone #4';
const GCP_SKU = 'N2 Instance Core running in Americas';

/** The line items of each provider: description → cost, one row each. Every
 *  cost is a different power of two, so a total names the rows it counts. */
const AWS_ROWS: readonly (readonly [string, number])[] = [
  [NAT_EU, 1],
  [NAT_US, 2],
  [SPOT_ZONE_2, 4],
  [SPOT_ZONE_4, 8],
  ['AWS Support', 16],
];
const AWS_2_ROWS: readonly (readonly [string, number])[] = [
  [NAT_EU, 32],
  ['Tax for product code AmazonEC2', 64],
];
/** A GCP SKU name, and a text an AWS row would have rewritten. */
const GCP_ROWS: readonly (readonly [string, number])[] = [
  [GCP_SKU, 128],
  [NAT_EU, 256],
];

let instance: DuckDBInstance;
let conn: DuckDBConnection;
let dataDir: string;

function branch(name: ProviderSourceBranch['name'], type: ProviderSourceBranch['type']): ProviderSourceBranch {
  return { name, type, periods: [PERIOD] };
}

function source(providers: readonly ProviderSourceBranch[], slim = false): string {
  return buildSource({ dataDir, tier: 'daily', dimensions, providers, costMetric: 'billed', slim });
}

/** `short_description → cost` over a source, costliest first. */
async function costByShortDescription(providers: readonly ProviderSourceBranch[], where = ''): Promise<Record<string, number>> {
  const rows = await queryAll(conn, `
    SELECT short_description, CAST(SUM(cost) AS DOUBLE) AS cost
    FROM ${source(providers)} ${where}
    GROUP BY short_description ORDER BY cost DESC`);
  return Object.fromEntries(rows.map(r => [String(r['short_description']), Number(r['cost'])]));
}

async function writeProvider(name: string, rows: readonly (readonly [string, number])[]): Promise<void> {
  await writeAwsUsageRows(conn, join(dataDir, name, 'raw', `daily-${PERIOD}`), rows.map(([description, cost], i) => ({
    start: `2026-03-10 0${String(i)}:00:00`,
    cost,
    resource: `arn:${name}:${String(i)}`,
    description,
  })));
}

beforeAll(async () => {
  instance = await DuckDBInstance.create();
  conn = await instance.connect();
  dataDir = await mkdtemp(join(tmpdir(), 'cg-short-description-'));
  await writeProvider(String(AWS), AWS_ROWS);
  await writeProvider(String(AWS_2), AWS_2_ROWS);
  await writeProvider(String(GCP), GCP_ROWS);
});

afterAll(async () => {
  conn.disconnectSync();
  instance.closeSync();
  await rm(dataDir, { recursive: true, force: true });
});

describe('awsShortDescriptionSql', () => {
  const cases: readonly (readonly [string, string])[] = [
    // The unit price, in each way AWS writes one.
    [NAT_EU, 'GB Data Processed by NAT Gateways'],
    ['$0.005 per 1,000 PUT, COPY, POST, or LIST requests', '1,000 PUT, COPY, POST, or LIST requests'],
    ['USD 0.14 per Aurora Capacity Unit hour running Aurora PostgreSQL Serverless v2', 'Aurora Capacity Unit hour running Aurora PostgreSQL Serverless v2'],
    ['USD3.2891 per Hrs for InstanceUsageIOOptimized:db.r8g.4xl', 'Hrs for InstanceUsageIOOptimized:db.r8g.4xl'],
    ['$ 8.057 per RDS db.r6g.8xlarge Multi-AZ instance hour (or partial hour) running PostgreSQL', 'RDS db.r6g.8xlarge Multi-AZ instance hour (or partial hour) running PostgreSQL'],
    ['5.00 USD per Terabytes for DataScannedInTB in EU (Ireland)', 'Terabytes for DataScannedInTB'],
    ['$0.00 for 800 Mbps per c5.xlarge instance-hour (or partial hour)', '800 Mbps per c5.xlarge instance-hour (or partial hour)'],
    ['USD 0.0 hourly fee per Linux/UNIX (Amazon VPC), t3.nano instance', 'hourly fee per Linux/UNIX (Amazon VPC), t3.nano instance'],
    // A leading number that is no price stays.
    ['1 year No Upfront Compute Savings Plan', '1 year No Upfront Compute Savings Plan'],
    ['50 GB-Mo Free storage in US East (N. Virginia)', '50 GB-Mo Free storage'],
    // The region, and the word leading to it.
    ['0.000001 per data event recorded in EU (Dublin) region', 'data event recorded'],
    ['$0.088 per GB-month of General Purpose (gp3) provisioned storage - EU (Ireland)', 'GB-month of General Purpose (gp3) provisioned storage'],
    ['AWS Fargate - vCPU - Asia Pacific (Sydney)', 'AWS Fargate - vCPU'],
    ['Amazon EKS cluster usage in US East (N. Virginia)', 'Amazon EKS cluster usage'],
    ['From Asia Pacific (Sydney) CW Network Monitor Hybrid', 'CW Network Monitor Hybrid'],
    ['$0.02 per GB - US West (Oregon) data transfer to EU (Ireland)', 'GB data transfer'],
    // Not a region: the area's name ends another word, or is no word of its own.
    ['$0.40 per million requests to a QUEUE (FIFO)', 'million requests to a QUEUE (FIFO)'],
    ['$0.01 per GB data transfer into EU (Ireland)', 'GB data transfer into'],
    // "region" after the name goes with it, in either case, as a whole word.
    ['$0.003 per Configuration Item recorded in EU (Ireland) Region', 'Configuration Item recorded'],
    ['$0.01 per GB - US East (N. Virginia) regional data transfer', 'GB regional data transfer'],
    // A Spot price's zone.
    [SPOT_ZONE_4, 'r6id.16xlarge Linux/UNIX Spot Instance-hour'],
    // Marketplace boilerplate, tax, and ids.
    ['AWS Marketplace software usage|eu-west-1|Cache Read Tokens - Standard', 'Cache Read Tokens - Standard'],
    ['AWS Marketplace hourly software usage|eu-west-1|t2.small', 't2.small'],
    ['Tax for product code AmazonEC2 usage type EUC1-BoxUsage:m5.large', 'Tax'],
    ['Unused commitment for arn:aws:ec2:eu-west-1:123456789012:reserved-instances/0f0f0f0f-aaaa-bbbb-cccc-121212121212', 'Unused commitment'],
    ['MB - Service Issue, credit id: 4242, application type: AfterDiscounts, credit from account: 123456789012', 'MB - Service Issue'],
    ['Tax refund line item for refundLineItem : ab5c8af3afd92c0f0ae5c336608fd644ba7b5e28', 'Tax refund line item for refundLineItem'],
    // Nothing to remove.
    ['AWS Support', 'AWS Support'],
    ['Linux/UNIX (Amazon VPC), c6a.large reserved instance applied', 'Linux/UNIX (Amazon VPC), c6a.large reserved instance applied'],
    // A description that is only a price keeps its text.
    ['$0.10 per ', '$0.10 per '],
    ['', ''],
  ];

  it.each(cases)('%s → %s', async (raw, expected) => {
    const rows = await runPrepared(conn, `SELECT ${awsShortDescriptionSql('$1')} AS short`, [raw]);
    expect(rows[0]?.['short']).toBe(expected);
  });

  it('reads a missing description as empty', async () => {
    const rows = await queryAll(conn, `SELECT ${awsShortDescriptionSql('CAST(NULL AS VARCHAR)')} AS short`);
    expect(rows[0]?.['short']).toBe('');
  });
});

describe('buildSource short_description', () => {
  it('groups an AWS charge across its prices, regions and zones', async () => {
    expect(await costByShortDescription([branch(AWS, 'aws')])).toEqual({
      'AWS Support': 16,
      'r6id.16xlarge Linux/UNIX Spot Instance-hour': 12,
      'GB Data Processed by NAT Gateways': 3,
    });
  });

  it('keeps every line item once, with its description', async () => {
    const rows = await queryAll(conn, `
      SELECT description, short_description, CAST(cost AS DOUBLE) AS cost
      FROM ${source([branch(AWS, 'aws')])} ORDER BY cost`);
    expect(rows.map(r => [r['description'], r['short_description'], r['cost']])).toEqual([
      [NAT_EU, 'GB Data Processed by NAT Gateways', 1],
      [NAT_US, 'GB Data Processed by NAT Gateways', 2],
      [SPOT_ZONE_2, 'r6id.16xlarge Linux/UNIX Spot Instance-hour', 4],
      [SPOT_ZONE_4, 'r6id.16xlarge Linux/UNIX Spot Instance-hour', 8],
      ['AWS Support', 'AWS Support', 16],
    ]);
  });

  it('filters on the short value', async () => {
    expect(await costByShortDescription([branch(AWS, 'aws')], `WHERE short_description = 'GB Data Processed by NAT Gateways'`))
      .toEqual({ 'GB Data Processed by NAT Gateways': 3 });
  });

  it('shortens every AWS provider of a workspace', async () => {
    expect(await costByShortDescription([branch(AWS, 'aws'), branch(AWS_2, 'aws')])).toEqual({
      Tax: 64,
      'GB Data Processed by NAT Gateways': 35,
      'AWS Support': 16,
      'r6id.16xlarge Linux/UNIX Spot Instance-hour': 12,
    });
  });

  it('removes nothing from a GCP description, also one an AWS row would have rewritten', async () => {
    expect(await costByShortDescription([branch(AWS, 'aws'), branch(GCP, 'gcp')], `WHERE provider = 'gcp-main'`))
      .toEqual({ [NAT_EU]: 256, [GCP_SKU]: 128 });
    expect(await costByShortDescription([branch(GCP, 'gcp')])).toEqual({ [NAT_EU]: 256, [GCP_SKU]: 128 });
    expect((await costByShortDescription([branch(AWS, 'aws'), branch(GCP, 'gcp')]))['GB Data Processed by NAT Gateways']).toBe(3);
  });

  it('shortens the rows the join does not hold the same way', async () => {
    const read = `read_parquet(${sqlStringLiteral(join(dataDir, String(AWS), 'raw', `daily-${PERIOD}`, '*.parquet'))})`;
    const rows = `SELECT 'aws-main' AS provider, COALESCE(ChargeDescription, '') AS description, BilledCost AS cost FROM ${read}`;
    const totals = async (joinedDescriptions: number): Promise<Record<string, number>> => {
      const result = await queryAll(conn, `
        SELECT short_description, CAST(SUM(cost) AS DOUBLE) AS cost
        FROM ${shortDescriptionSource(rows, [{ name: 'aws-main', type: 'aws', read }], { joinedDescriptions })}
        GROUP BY short_description`);
      return Object.fromEntries(result.map(r => [String(r['short_description']), Number(r['cost'])]));
    };
    const expected = { 'AWS Support': 16, 'r6id.16xlarge Linux/UNIX Spot Instance-hour': 12, 'GB Data Processed by NAT Gateways': 3 };
    // Five descriptions: a join of one, and of none, leaves the rest to the per-row rewrite.
    expect(await totals(1)).toEqual(expected);
    expect(await totals(0)).toEqual(expected);
    expect(await totals(100)).toEqual(expected);
  });

  it('reads a line item without a description as empty', async () => {
    const dir = join(dataDir, 'aws-null', 'raw', `daily-${PERIOD}`);
    await writeAwsUsageRows(conn, dir, [{ start: '2026-03-10 00:00:00', cost: 5, resource: 'arn:null', description: 'placeholder' }]);
    await conn.run(`
      COPY (SELECT * REPLACE (CAST(NULL AS VARCHAR) AS ChargeDescription) FROM read_parquet(${sqlStringLiteral(join(dir, 'data.parquet'))}))
      TO ${sqlStringLiteral(join(dir, 'null.parquet'))} (FORMAT PARQUET)`);
    await rm(join(dir, 'data.parquet'));
    expect(await costByShortDescription([branch(asProviderName('aws-null'), 'aws')])).toEqual({ '': 5 });
  });

  it('is left out of a slim source, with the description', async () => {
    const columns = (await queryAll(conn, `DESCRIBE SELECT * FROM ${source([branch(AWS, 'aws')], true)}`)).map(r => String(r['column_name']));
    expect(columns).not.toContain('short_description');
    expect(columns).not.toContain('description');
    expect((await queryAll(conn, `DESCRIBE SELECT * FROM ${source([branch(AWS, 'aws')])}`)).map(r => String(r['column_name'])))
      .toContain('short_description');
  });

  it('is stored in the rollup partition once the dimension is on', async () => {
    const enabled: DimensionsConfig = {
      builtIn: dimensions.builtIn.map(d => (d.name === SHORT ? { name: d.name, label: d.label, field: d.field } : d)),
      tags: [],
    };
    const file = join(dataDir, 'rollup.parquet');
    await conn.run(buildRollupPartitionQuery(PERIOD, 'daily', file, {
      dataDir, dimensions: enabled, providers: [{ name: AWS, type: 'aws', availablePeriods: [PERIOD] }],
    }));
    const rows = await queryAll(conn, `
      SELECT short_description, cost, CAST(line_items AS INTEGER) AS line_items
      FROM read_parquet(${sqlStringLiteral(file)}) ORDER BY cost`);
    expect(rows.map(r => [r['short_description'], r['cost'], r['line_items']])).toEqual([
      ['GB Data Processed by NAT Gateways', 3, 2],
      ['r6id.16xlarge Linux/UNIX Spot Instance-hour', 12, 2],
      ['AWS Support', 16, 1],
    ]);
  });

  it('groups and filters a cost query by the dimension', async () => {
    const providers: readonly ProviderSourceSpec[] = [{ name: AWS, type: 'aws', availablePeriods: [PERIOD] }];
    const dateRange = { start: asDateString('2026-03-01'), end: asDateString('2026-03-31') };
    const grouped = buildCostQuery({ groupBy: SHORT, dateRange, filters: {} }, { dataDir, dimensions, providers });
    const totals = new Map((await runPrepared(conn, grouped.sql, grouped.params)).map(r => [String(r['entity']), Number(r['total_cost'])]));
    expect(Object.fromEntries(totals)).toEqual({
      'AWS Support': 16,
      'r6id.16xlarge Linux/UNIX Spot Instance-hour': 12,
      'GB Data Processed by NAT Gateways': 3,
    });

    const filtered = buildCostQuery(
      { groupBy: asDimensionId('service'), dateRange, filters: { [SHORT]: [asTagValue('GB Data Processed by NAT Gateways')] } },
      { dataDir, dimensions, providers },
    );
    const rows = await runPrepared(conn, filtered.sql, filtered.params);
    expect(new Set(rows.map(r => Number(r['total_cost'])))).toEqual(new Set([3]));
  });
});

/**
 * Either provider's short description is cut to a maximum length: 50
 * characters, or the `maxLength` the dimension sets.
 */
describe('the length a short description is cut to', () => {
  const AWS_LONG = asProviderName('aws-long');
  const GCP_LONG = asProviderName('gcp-long');
  // 50 characters once the price is gone: kept whole.
  const AWS_50 = '$0.01 per GB-month of storage used in the Standard tier (50)';
  // The same charge for two engines, alike for the first 57 characters.
  const RDS_POSTGRES = 'USD 1.12 per RDS db.r5.xlarge Multi-AZ instance hour (or partial hour) running PostgreSQL';
  const RDS_MYSQL = 'USD 1.10 per RDS db.r5.xlarge Multi-AZ instance hour (or partial hour) running MySQL';
  const GCP_TO_EMEA = 'Network Internet Data Transfer Out from Americas to EMEA';
  const GCP_TO_APAC = 'Network Internet Data Transfer Out from Americas to APAC';

  const withLength = (maxLength: number): DimensionsConfig => ({
    builtIn: dimensions.builtIn.map(d => (d.name === SHORT ? { ...d, maxLength } : d)),
    tags: [],
  });
  const totals = async (providers: readonly ProviderSourceBranch[], dims: DimensionsConfig = dimensions): Promise<Record<string, number>> => {
    const rows = await queryAll(conn, `
      SELECT short_description, CAST(SUM(cost) AS DOUBLE) AS cost
      FROM ${buildSource({ dataDir, tier: 'daily', dimensions: dims, providers, costMetric: 'billed' })}
      GROUP BY short_description`);
    return Object.fromEntries(rows.map(r => [String(r['short_description']), Number(r['cost'])]));
  };

  beforeAll(async () => {
    await writeProvider(String(AWS_LONG), [[AWS_50, 1], [RDS_POSTGRES, 2], [RDS_MYSQL, 4]]);
    await writeProvider(String(GCP_LONG), [[GCP_SKU, 8], [GCP_TO_EMEA, 16], [GCP_TO_APAC, 32]]);
  });

  const cases: readonly (readonly [string, number, string])[] = [
    ['short', 10, 'short'],
    ['exactly 10', 10, 'exactly 10'],
    ['eleven char', 10, 'eleven cha…'],
    ['two\nlines of text', 10, 'two\nlines …'],
    ['', 10, ''],
  ];
  it.each(cases)('cuts %j at %i characters to %j', async (value, maxLength, expected) => {
    const rows = await runPrepared(conn, `SELECT ${cutShortDescriptionSql('$1', maxLength)} AS short`, [value]);
    expect(rows[0]?.['short']).toBe(expected);
  });

  it('cuts at 50 characters, and marks what it cut', async () => {
    expect('GB-month of storage used in the Standard tier (50)').toHaveLength(50);
    expect(await totals([branch(AWS_LONG, 'aws')])).toEqual({
      'GB-month of storage used in the Standard tier (50)': 1,
      // The two engines' names are past the cut: one value.
      'RDS db.r5.xlarge Multi-AZ instance hour (or partia…': 6,
    });
    expect(await totals([branch(GCP_LONG, 'gcp')])).toEqual({
      [GCP_SKU]: 8,
      'Network Internet Data Transfer Out from Americas t…': 48,
    });
  });

  it('cuts both providers of a mixed workspace alike', async () => {
    expect(await totals([branch(AWS_LONG, 'aws'), branch(GCP_LONG, 'gcp')])).toEqual({
      'GB-month of storage used in the Standard tier (50)': 1,
      'RDS db.r5.xlarge Multi-AZ instance hour (or partia…': 6,
      [GCP_SKU]: 8,
      'Network Internet Data Transfer Out from Americas t…': 48,
    });
  });

  it('cuts where the dimension says', async () => {
    expect(await totals([branch(GCP_LONG, 'gcp')], withLength(20))).toEqual({
      'N2 Instance Core run…': 8,
      'Network Internet Dat…': 48,
    });
    // Long enough for the whole of each.
    expect(await totals([branch(AWS_LONG, 'aws'), branch(GCP_LONG, 'gcp')], withLength(200))).toEqual({
      'GB-month of storage used in the Standard tier (50)': 1,
      'RDS db.r5.xlarge Multi-AZ instance hour (or partial hour) running PostgreSQL': 2,
      'RDS db.r5.xlarge Multi-AZ instance hour (or partial hour) running MySQL': 4,
      [GCP_SKU]: 8,
      [GCP_TO_EMEA]: 16,
      [GCP_TO_APAC]: 32,
    });
  });

  it('cuts the rows the join does not hold at the same length', async () => {
    const read = `read_parquet(${sqlStringLiteral(join(dataDir, String(AWS_LONG), 'raw', `daily-${PERIOD}`, '*.parquet'))})`;
    const rows = `SELECT 'aws-long' AS provider, COALESCE(ChargeDescription, '') AS description, BilledCost AS cost FROM ${read}`;
    const result = await queryAll(conn, `
      SELECT short_description, CAST(SUM(cost) AS DOUBLE) AS cost
      FROM ${shortDescriptionSource(rows, [{ name: 'aws-long', type: 'aws', read }], { maxLength: 20, joinedDescriptions: 0 })}
      GROUP BY short_description`);
    expect(Object.fromEntries(result.map(r => [String(r['short_description']), Number(r['cost'])]))).toEqual({
      'GB-month of storage …': 1,
      'RDS db.r5.xlarge Mul…': 6,
    });
  });

  it('reads a length outside 10 to 200, or no whole number, as the default', () => {
    expect(shortDescriptionLength(dimensions)).toBe(50);
    expect(shortDescriptionLength(withLength(10))).toBe(10);
    expect(shortDescriptionLength(withLength(200))).toBe(200);
    for (const invalid of [9, 201, 0, -5, 20.5, Number.NaN]) {
      expect(shortDescriptionLength(withLength(invalid))).toBe(50);
    }
    // The length is the column's: a dimension on another column sets none.
    expect(shortDescriptionLength({ builtIn: [{ name: asDimensionId('description'), label: 'Description', field: 'description', maxLength: 20 }] })).toBe(50);
  });
});

/**
 * DuckDB drops the join nothing reads from under a GROUP BY, and keeps it
 * under other shapes. The builders of those ask for a source without the
 * column unless their query names it: `short_descriptions` is the join.
 */
describe('a query DuckDB keeps the join under', () => {
  const JOIN = 'short_descriptions';
  const SERVICE = asDimensionId('service');
  const NAT = 'GB Data Processed by NAT Gateways';
  const dateRange = { start: asDateString('2026-03-10'), end: asDateString('2026-03-10') };
  const providers: readonly ProviderSourceSpec[] = [{ name: AWS, type: 'aws', availablePeriods: [PERIOD] }];
  const enabled: DimensionsConfig = {
    builtIn: dimensions.builtIn.map(d => (d.name === SHORT ? { name: d.name, label: d.label, field: d.field } : d)),
    tags: [],
  };
  /** A cost scope whose one rule drops the NAT charges, by their short description. */
  const natExcluded: CostScopeConfig = {
    costMetric: 'billed',
    rules: [{ id: 'nat', name: 'NAT', enabled: true, builtIn: false, conditions: [{ dimensionId: SHORT, values: [asTagValue(NAT)] }] }],
  };
  const context = (extra: Partial<QueryContextOptions> = {}): QueryContextOptions => ({ dataDir, dimensions, providers, ...extra });

  it('tells a query that names the column from one that does not', () => {
    expect(namesShortDescription(['service', `COALESCE(short_description, '')`])).toBe(true);
    expect(namesShortDescription(['service', 'description', 'usage_date BETWEEN $1 AND $2'])).toBe(false);
    expect(namesShortDescription([])).toBe(false);
  });

  it('builds a source without the column when asked', async () => {
    const sql = buildSource({ dataDir, tier: 'daily', dimensions, providers: [branch(AWS, 'aws'), branch(GCP, 'gcp')], costMetric: 'billed', shortDescription: false });
    expect(sql).not.toContain(JOIN);
    const columns = (await queryAll(conn, `DESCRIBE SELECT * FROM ${sql}`)).map(r => String(r['column_name']));
    expect(columns).toContain('description');
    expect(columns).not.toContain('short_description');
  });

  it('joins a trend query only when its group-by, a filter or a rule names the column', async () => {
    const trend = (groupBy: typeof SHORT, extra: Partial<QueryContextOptions> = {}, filters: FilterMap = {}): ReturnType<typeof buildTrendQuery> =>
      buildTrendQuery({ groupBy, dateRange, filters, deltaThreshold: asDollars(0), percentThreshold: 0 }, context(extra));
    const current = async (query: ReturnType<typeof buildTrendQuery>): Promise<Record<string, number>> =>
      Object.fromEntries((await runPrepared(conn, query.sql, query.params)).map(r => [String(r['entity']), Number(r['current_cost'])]));

    const byService = trend(SERVICE);
    expect(byService.sql).not.toContain(JOIN);
    expect(Object.values(await current(byService))).toEqual([31]);

    const byShort = trend(SHORT);
    expect(byShort.sql).toContain(JOIN);
    expect(await current(byShort)).toEqual({ 'AWS Support': 16, 'r6id.16xlarge Linux/UNIX Spot Instance-hour': 12, [NAT]: 3 });

    const filtered = trend(SERVICE, {}, { [SHORT]: [asTagValue(NAT)] });
    expect(filtered.sql).toContain(JOIN);
    expect(Object.values(await current(filtered))).toEqual([3]);

    const scoped = trend(SERVICE, { costScope: natExcluded });
    expect(scoped.sql).toContain(JOIN);
    expect(Object.values(await current(scoped))).toEqual([28]);
  });

  it('joins a cardinality probe only when a field or a rule names the column', async () => {
    const counts = async (fields: readonly string[], extra: Partial<QueryContextOptions> = {}): Promise<{ sql: string; row: Record<string, number> }> => {
      const query = buildDimCardinalityQuery(fields, dateRange, context(extra));
      const row = (await runPrepared(conn, query.sql, query.params))[0] ?? {};
      return { sql: query.sql, row: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)])) };
    };

    const plain = await counts(['service', 'description']);
    expect(plain.sql).not.toContain(JOIN);
    expect(plain.row).toEqual({ service: 1, description: 5, row_count: 5 });

    const short = await counts(['short_description']);
    expect(short.sql).toContain(JOIN);
    expect(short.row).toEqual({ short_description: 3, row_count: 5 });

    const scoped = await counts(['description'], { costScope: natExcluded });
    expect(scoped.sql).toContain(JOIN);
    expect(scoped.row).toEqual({ description: 3, row_count: 3 });
  });

  it('joins a grain probe only when the grain or a rule names the column', async () => {
    const probe = async (dims: DimensionsConfig, grain: readonly string[], extra: Partial<QueryContextOptions> = {}): Promise<{ sql: string; row: Record<string, number> }> => {
      const sql = buildGrainProbeQuery(PERIOD, grain, context({ dimensions: dims, ...extra }));
      const row = (await queryAll(conn, sql))[0] ?? {};
      return { sql, row: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)])) };
    };

    const plain = await probe(dimensions, ['usage_date', 'service']);
    expect(plain.sql).not.toContain(JOIN);
    expect(plain.row).toMatchObject({ line_items: 5, grain_rows: 1 });

    const withShort = await probe(enabled, ['usage_date', 'service', 'short_description']);
    expect(withShort.sql).toContain(JOIN);
    expect(withShort.row).toMatchObject({ line_items: 5, grain_rows: 3 });

    const scoped = await probe(dimensions, ['usage_date', 'service'], { costScope: natExcluded });
    expect(scoped.sql).toContain(JOIN);
    expect(scoped.row).toMatchObject({ line_items: 3, grain_rows: 1 });
  });
});
