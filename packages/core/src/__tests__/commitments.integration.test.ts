import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DuckDBInstance } from '@duckdb/node-api';
import type { DuckDBConnection } from '@duckdb/node-api';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCommitmentCoverageQuery,
  buildCommitmentListQuery,
  buildCommitmentSeriesQuery,
} from '../commitments/query.js';
import type { CommitmentQueryOptions } from '../commitments/query.js';
import { buildCommitmentCoverage, buildCommitmentList, buildCommitmentSeries } from '../commitments/result.js';
import { commitmentMetrics } from '../commitments/metrics.js';
import { sqlStringLiteral } from '../query/builder.js';
import type { ProviderSourceSpec } from '../query/builder.js';
import type { ParameterizedQuery } from '../query/parameterized.js';
import { asDateString, asDimensionId, asProviderName, tagDimColumn } from '../types/branded.js';
import type { DimensionsConfig, TagDimension } from '../types/config.js';
import type { DateRange, Granularity } from '../types/query.js';
import { runPrepared } from './helpers/duckdb-rows.js';
import type { Row } from './helpers/duckdb-rows.js';

/**
 * The commitment queries on real Parquet through real DuckDB: one AWS-shaped
 * month holding a savings plan and two reservations, the on-demand usage
 * around them, and the lines that must not count.
 */

const TEAM: TagDimension = { tagName: 'team', label: 'Team' };
const TEAM_ID = asDimensionId(tagDimColumn(TEAM));
const dimensions: DimensionsConfig = {
  builtIn: [
    { name: asDimensionId('account'), label: 'Account', field: 'account_id', displayField: 'account_name' },
    { name: asDimensionId('service'), label: 'Service', field: 'service' },
  ],
  tags: [TEAM],
};

const SP = 'arn:aws:savingsplans::999:savingsplan/sp-1';
const RI = 'arn:aws:ec2:eu-west-1:222:reserved-instances/ri-1';
const RI_NO_PURCHASE = 'arn:aws:rds:us-east-1:222:ri:ri-2';

const EC2 = `'Amazon Elastic Compute Cloud', 'AmazonEC2'`;
const SP_SERVICE = `'Savings Plans for AWS Compute usage', 'ComputeSavingsPlans'`;

interface Line {
  readonly day: string;
  readonly account: '111' | '222' | '999';
  readonly region?: string;
  /** `'ServiceName', 'x_ServiceCode'`, quoted. */
  readonly service: string;
  readonly operation: string;
  readonly unit: string;
  readonly meter?: string;
  readonly description?: string;
  readonly category?: 'Usage' | 'Purchase' | 'Tax';
  readonly pricing: 'Standard' | 'Committed' | 'Dynamic' | null;
  readonly status?: 'Used' | 'Unused';
  readonly commitment?: readonly [id: string, type: string];
  readonly effective: number;
  readonly contracted: number;
  readonly billed?: number;
  readonly team?: string;
}

const ACCOUNT_NAMES = { '111': 'Prod', '222': 'Dev', '999': 'Payer' } as const;

const JANUARY: readonly Line[] = [
  // Covered usage: a savings plan and a reservation on the same day, the
  // reservation again a week later, and a second reservation on RDS.
  { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [SP, 'Savings Plan'], effective: 60, contracted: 100, team: 'core' },
  { day: '2026-01-05', account: '222', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [RI, 'Reservation'], effective: 30, contracted: 40, team: 'data' },
  { day: '2026-01-12', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [RI, 'Reservation'], effective: 15, contracted: 20 },
  { day: '2026-01-07', account: '222', region: 'us-east-1', service: `'Amazon Relational Database Service', 'AmazonRDS'`, operation: 'CreateDBInstance', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [RI_NO_PURCHASE, 'Reservation'], effective: 8, contracted: 12 },
  // The plan's unused part, on the plan itself: AWS repeats the fee as its
  // contracted cost, which is no on-demand value.
  { day: '2026-01-06', account: '999', region: '', service: SP_SERVICE, operation: '', unit: '', meter: 'ComputeSP:1yrNoUpfront', description: `Unused commitment for ${SP}`, pricing: 'Committed', status: 'Unused', commitment: [SP, 'Savings Plan'], effective: 10, contracted: 10 },
  // On demand, of a kind a commitment covered: eligible.
  { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Standard', effective: 50, contracted: 50, team: 'core' },
  // On demand, of kinds no commitment covered: the same service by another
  // unit, and the same operation-less unit on another service.
  { day: '2026-01-05', account: '111', service: EC2, operation: 'CreateVolume', unit: 'GB-Mo', pricing: 'Standard', effective: 70, contracted: 70, team: 'core' },
  { day: '2026-01-05', account: '111', service: `'Amazon ElastiCache', 'AmazonElastiCache'`, operation: 'CreateCacheCluster', unit: 'Hours', pricing: 'Standard', effective: 25, contracted: 25 },
  // Spot is neither covered nor on demand.
  { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Dynamic', effective: 5, contracted: 5 },
  // The fees: the plan's on the payer, the reservation's on its holder.
  { day: '2026-01-01', account: '999', region: '', service: SP_SERVICE, operation: '', unit: '', meter: 'ComputeSP:1yrNoUpfront', description: '1 year No Upfront Compute Savings Plan', category: 'Purchase', pricing: 'Committed', commitment: [SP, 'Savings Plan'], effective: 0, contracted: 70, billed: 70 },
  { day: '2026-01-01', account: '222', service: EC2, operation: 'RunInstances', unit: 'Hours', meter: 'EU-HeavyUsage:m5.large', description: 'USD 0.04 hourly fee per Linux/UNIX, m5.large instance', category: 'Purchase', pricing: 'Committed', commitment: [RI, 'Reservation'], effective: 0, contracted: 45, billed: 45 },
  { day: '2026-01-01', account: '999', region: '', service: `'Tax', 'AWSTax'`, operation: '', unit: '', category: 'Tax', pricing: null, effective: 19, contracted: 19, billed: 19 },
];

// A day of February, in February's file: outside a January range.
const FEBRUARY: readonly Line[] = [
  { day: '2026-02-03', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Committed', status: 'Used', commitment: [SP, 'Savings Plan'], effective: 7, contracted: 9, team: 'core' },
];

const COLUMNS = `ChargePeriodStart, SubAccountId, SubAccountName, RegionId, ServiceName, x_ServiceCode, ServiceCategory,
  ChargeDescription, ConsumedQuantity, ResourceId, BilledCost, EffectiveCost, ListCost, ContractedCost, ChargeCategory,
  PricingCategory, CommitmentDiscountStatus, CommitmentDiscountId, CommitmentDiscountType, PricingUnit, x_Operation, SkuMeter, Tags`;

function sqlText(v: string | null | undefined): string {
  return v === null || v === undefined ? 'NULL::VARCHAR' : `'${v.replaceAll("'", "''")}'`;
}

function renderLine(l: Line): string {
  const tags = l.team === undefined ? 'MAP {}::MAP(VARCHAR, VARCHAR)' : `MAP {'team': '${l.team}'}`;
  return `(TIMESTAMP '${l.day} 00:00:00', '${l.account}', '${ACCOUNT_NAMES[l.account]}', ${sqlText(l.region ?? 'eu-west-1')}, ${l.service}, 'Compute',
    ${sqlText(l.description ?? 'usage')}, 1.0, 'arn:res', ${String(l.billed ?? (l.pricing === 'Committed' ? 0 : l.effective))}::DOUBLE, ${String(l.effective)}::DOUBLE,
    ${String(l.contracted * 1.2)}::DOUBLE, ${String(l.contracted)}::DOUBLE, '${l.category ?? 'Usage'}',
    ${sqlText(l.pricing)}, ${sqlText(l.status)}, ${sqlText(l.commitment?.[0])}, ${sqlText(l.commitment?.[1])}, ${sqlText(l.unit)},
    ${sqlText(l.operation)}, ${sqlText(l.meter ?? 'EU-BoxUsage:m5.large')}, ${tags})`;
}

async function writeLines(conn: DuckDBConnection, dir: string, lines: readonly Line[], exclude = ''): Promise<void> {
  await mkdir(dir, { recursive: true });
  const select = exclude.length > 0 ? `* EXCLUDE (${exclude})` : '*';
  await conn.run(`
    COPY (SELECT ${select} FROM (VALUES ${lines.map(renderLine).join(',\n')}) AS t(${COLUMNS}))
    TO ${sqlStringLiteral(join(dir, 'data.parquet').replaceAll('\\', '/'))} (FORMAT PARQUET)
  `);
}

const JAN: DateRange = { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') };

function provider(name: string, periods: readonly string[]): ProviderSourceSpec {
  return { name: asProviderName(name), type: 'aws', availablePeriods: periods };
}
const AWS = provider('aws', ['2026-01', '2026-02']);

describe('commitment queries (DuckDB execution)', () => {
  let db: DuckDBInstance;
  let conn: DuckDBConnection;
  let dataDir: string;

  function opts(...providers: ProviderSourceSpec[]): CommitmentQueryOptions {
    return { dataDir, dimensions, providers };
  }

  async function run(query: ParameterizedQuery | null): Promise<Row[]> {
    if (query === null) throw new Error('expected a query');
    return runPrepared(conn, query.sql, query.params);
  }

  async function series(range: DateRange, granularity?: Granularity, ...providers: ProviderSourceSpec[]) {
    return buildCommitmentSeries(await run(buildCommitmentSeriesQuery({ dateRange: range, granularity }, opts(...(providers.length > 0 ? providers : [AWS])))));
  }

  beforeAll(async () => {
    dataDir = (await mkdtemp(join(tmpdir(), 'cg-commitments-'))).replaceAll('\\', '/');
    db = await DuckDBInstance.create();
    conn = await db.connect();
    await writeLines(conn, join(dataDir, 'aws', 'raw', 'daily-2026-01'), JANUARY);
    await writeLines(conn, join(dataDir, 'aws', 'raw', 'daily-2026-02'), FEBRUARY);
    // A second export with on-demand usage of the kind the first one's
    // commitments cover, and none of its own.
    await writeLines(conn, join(dataDir, 'twin', 'raw', 'daily-2026-01'), [
      { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Standard', effective: 1000, contracted: 1000 },
    ]);
    // An export from a provider that writes none of the optional columns.
    await writeLines(conn, join(dataDir, 'bare', 'raw', 'daily-2026-01'), [
      { day: '2026-01-05', account: '111', service: EC2, operation: 'RunInstances', unit: 'Hours', pricing: 'Standard', effective: 500, contracted: 500 },
    ], 'CommitmentDiscountId, CommitmentDiscountType, PricingUnit');
  });

  afterAll(async () => {
    conn.closeSync();
    db.closeSync();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('sums used, unused, covered and eligible on-demand cost over the range', async () => {
    const { totals } = await series(JAN);
    expect(totals).toEqual({ usedCost: 113, unusedCost: 10, coveredOnDemandCost: 172, uncoveredOnDemandCost: 50 });
    const metrics = commitmentMetrics(totals);
    expect(metrics.netSavings).toBe(49);
    expect(metrics.utilization).toBeCloseTo(113 / 123, 10);
    expect(metrics.coverage).toBeCloseTo(172 / 222, 10);
    expect(metrics.effectiveSavingsRate).toBeCloseTo(49 / 222, 10);
  });

  it('splits the totals by commitment type, the costliest first', async () => {
    const { byType } = await series(JAN);
    expect(byType).toEqual([
      { type: 'Savings Plan', usedCost: 60, unusedCost: 10, coveredOnDemandCost: 100, uncoveredOnDemandCost: 0 },
      { type: 'Reservation', usedCost: 53, unusedCost: 0, coveredOnDemandCost: 72, uncoveredOnDemandCost: 0 },
    ]);
  });

  it('buckets the series by day, week or month', async () => {
    const daily = await series(JAN);
    expect(daily.series).toEqual([
      { date: '2026-01-05', usedCost: 90, unusedCost: 0, coveredOnDemandCost: 140, uncoveredOnDemandCost: 50, coveredByType: { 'Savings Plan': 100, Reservation: 40 } },
      { date: '2026-01-06', usedCost: 0, unusedCost: 10, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0, coveredByType: {} },
      { date: '2026-01-07', usedCost: 8, unusedCost: 0, coveredOnDemandCost: 12, uncoveredOnDemandCost: 0, coveredByType: { Reservation: 12 } },
      { date: '2026-01-12', usedCost: 15, unusedCost: 0, coveredOnDemandCost: 20, uncoveredOnDemandCost: 0, coveredByType: { Reservation: 20 } },
    ]);
    const weekly = await series(JAN, 'weekly');
    expect(weekly.series.map(p => [p.date, p.usedCost, p.unusedCost])).toEqual([['2026-01-05', 98, 10], ['2026-01-12', 15, 0]]);
    const monthly = await series(JAN, 'monthly');
    expect(monthly.series.map(p => [p.date, p.usedCost])).toEqual([['2026-01-01', 113]]);
    expect(monthly.totals).toEqual(daily.totals);
  });

  it('reads the days of the range only, from whichever file holds them', async () => {
    const both = await series({ start: asDateString('2026-01-12'), end: asDateString('2026-02-28') });
    expect(both.totals).toEqual({ usedCost: 22, unusedCost: 0, coveredOnDemandCost: 29, uncoveredOnDemandCost: 0 });
  });

  it('counts on-demand usage as eligible only where a commitment covered that kind in the range', async () => {
    // The 6th has the unused line only: with no covered usage in the range,
    // no on-demand usage is of a covered kind.
    const oneDay = await series({ start: asDateString('2026-01-06'), end: asDateString('2026-01-06') });
    expect(oneDay.totals).toEqual({ usedCost: 0, unusedCost: 10, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0 });
  });

  it('keeps one provider\'s commitments from making another\'s usage eligible', async () => {
    const twin = provider('twin', ['2026-01']);
    const { totals } = await series(JAN, undefined, AWS, twin);
    expect(totals.uncoveredOnDemandCost).toBe(50);
  });

  it('reads an export without the commitment columns as having no commitments', async () => {
    const bare = provider('bare', ['2026-01']);
    expect((await series(JAN, undefined, bare)).totals).toEqual({ usedCost: 0, unusedCost: 0, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0 });
    expect(buildCommitmentList(await run(buildCommitmentListQuery({ dateRange: JAN }, opts(bare))), new Map())).toEqual({ commitments: [], commitmentCount: 0 });
  });

  it('builds no query when no provider holds a day of the range', () => {
    const december: DateRange = { start: asDateString('2025-12-01'), end: asDateString('2025-12-31') };
    const none = opts(provider('aws', []));
    expect(buildCommitmentSeriesQuery({ dateRange: december }, none)).toBeNull();
    expect(buildCommitmentListQuery({ dateRange: december }, none)).toBeNull();
    expect(buildCommitmentCoverageQuery({ dateRange: december, groupBy: asDimensionId('service') }, none)).toBeNull();
  });

  it('lists each commitment, the most unused first, described by its purchase line', async () => {
    const { commitments, commitmentCount } = buildCommitmentList(
      await run(buildCommitmentListQuery({ dateRange: JAN }, opts(AWS))),
      new Map([['222', 'Development']]),
    );
    expect(commitmentCount).toBe(3);
    expect(commitments).toEqual([
      {
        provider: 'aws', id: SP, type: 'Savings Plan',
        description: '1 year No Upfront Compute Savings Plan', skuMeter: 'ComputeSP:1yrNoUpfront',
        service: 'Savings Plans for AWS Compute usage', region: '',
        accountId: '999', accountName: 'Payer',
        usedCost: 60, unusedCost: 10, coveredOnDemandCost: 100,
      },
      {
        provider: 'aws', id: RI, type: 'Reservation',
        description: 'USD 0.04 hourly fee per Linux/UNIX, m5.large instance', skuMeter: 'EU-HeavyUsage:m5.large',
        service: 'Amazon Elastic Compute Cloud', region: 'eu-west-1',
        accountId: '222', accountName: 'Development',
        usedCost: 45, unusedCost: 0, coveredOnDemandCost: 60,
      },
      // No purchase or unused line: only what the covered usage says.
      {
        provider: 'aws', id: RI_NO_PURCHASE, type: 'Reservation',
        description: '', skuMeter: '',
        service: 'Amazon Relational Database Service', region: 'us-east-1',
        accountId: '', accountName: '',
        usedCost: 8, unusedCost: 0, coveredOnDemandCost: 12,
      },
    ]);
  });

  it('describes a commitment by its purchase line when the range starts after it', async () => {
    // The reservation's fee is on the 1st; the range starts on the 10th.
    const { commitments } = buildCommitmentList(
      await run(buildCommitmentListQuery({ dateRange: { start: asDateString('2026-01-10'), end: asDateString('2026-01-31') } }, opts(AWS))),
      new Map(),
    );
    expect(commitments.map(c => [c.id, c.description, c.usedCost])).toEqual([[RI, 'USD 0.04 hourly fee per Linux/UNIX, m5.large instance', 15]]);
  });

  it('splits coverage by a built-in dimension, without the unused commitment', async () => {
    const { rows, entityCount } = buildCommitmentCoverage(await run(buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('account') }, opts(AWS))));
    expect(entityCount).toBe(2);
    expect(rows).toEqual([
      { entity: '111', usedCost: 75, coveredOnDemandCost: 120, uncoveredOnDemandCost: 50 },
      { entity: '222', usedCost: 38, coveredOnDemandCost: 52, uncoveredOnDemandCost: 0 },
    ]);
  });

  it('splits coverage by a tag, untagged usage under the empty value', async () => {
    const { rows } = buildCommitmentCoverage(await run(buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: TEAM_ID }, opts(AWS))));
    expect(rows).toEqual([
      { entity: 'core', usedCost: 60, coveredOnDemandCost: 100, uncoveredOnDemandCost: 50 },
      { entity: 'data', usedCost: 30, coveredOnDemandCost: 40, uncoveredOnDemandCost: 0 },
      { entity: '', usedCost: 23, coveredOnDemandCost: 32, uncoveredOnDemandCost: 0 },
    ]);
  });

  it('fills a tag from its account fallback when splitting by it, and joins the org accounts for nothing else', async () => {
    const orgAccountsPath = join(dataDir, 'org-accounts.json');
    await writeFile(orgAccountsPath, JSON.stringify([
      { id: '111', ouPath: '/', tags: { team: 'platform' } },
      { id: '222', ouPath: '/', tags: {} },
    ]));
    const withFallback: CommitmentQueryOptions = {
      dataDir,
      dimensions: { ...dimensions, tags: [{ ...TEAM, accountTagFallback: 'team' }] },
      orgAccountsPath,
      providers: [AWS],
    };
    const byTeam = buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: TEAM_ID }, withFallback);
    // The untagged reservation hours of account 111 take its team; those of
    // account 222, which has none, stay untagged.
    expect(buildCommitmentCoverage(await run(byTeam)).rows).toEqual([
      { entity: 'core', usedCost: 60, coveredOnDemandCost: 100, uncoveredOnDemandCost: 50 },
      { entity: 'data', usedCost: 30, coveredOnDemandCost: 40, uncoveredOnDemandCost: 0 },
      { entity: 'platform', usedCost: 15, coveredOnDemandCost: 20, uncoveredOnDemandCost: 0 },
      { entity: '', usedCost: 8, coveredOnDemandCost: 12, uncoveredOnDemandCost: 0 },
    ]);
    // The join costs a hash probe per row: only the split by that tag pays it.
    expect(byTeam?.sql).toContain('read_json');
    expect(buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('account') }, withFallback)?.sql).not.toContain('read_json');
    expect(buildCommitmentSeriesQuery({ dateRange: JAN }, withFallback)?.sql).not.toContain('read_json');
    expect(buildCommitmentListQuery({ dateRange: JAN }, withFallback)?.sql).not.toContain('read_json');
    expect((await series(JAN)).totals).toEqual(buildCommitmentSeries(await run(buildCommitmentSeriesQuery({ dateRange: JAN }, withFallback))).totals);
  });

  it('refuses a group-by that is no configured dimension', () => {
    expect(() => buildCommitmentCoverageQuery({ dateRange: JAN, groupBy: asDimensionId('x; DROP TABLE t') }, opts(AWS))).toThrow(/Unknown dimension/);
  });
});
