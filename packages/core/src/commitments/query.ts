import type { DimensionsConfig, TagDimension } from '../types/config.js';
import type { CommitmentCoverageParams, CommitmentsParams } from '../types/commitments.js';
import { COMMITMENT_COVERAGE_ROW_LIMIT, COMMITMENT_ROW_LIMIT } from '../types/commitments.js';
import type { DateRange } from '../types/query.js';
import {
  buildSource,
  groupValueSql,
  providerBranchesForRange,
  resolveField,
  usageDateBucketExpr,
} from '../query/builder.js';
import type { ProviderSourceSpec } from '../query/builder.js';
import { QueryBuilder, type ParameterizedQuery } from '../query/parameterized.js';

/** What a commitment query reads from: the raw daily files. The rollup holds
 *  neither the contracted cost nor the commitment a row belongs to. */
export interface CommitmentQueryOptions {
  readonly dataDir: string;
  readonly dimensions: DimensionsConfig;
  readonly orgAccountsPath?: string | undefined;
  readonly providers: readonly ProviderSourceSpec[];
}

/** The commitment source for the range, null when no provider has a billing
 *  period on disk holding a day of it: there is nothing to read, and a glob
 *  matching no file fails the query. The effective cost is read whatever the
 *  cost scope's metric, since a commitment's cost only exists amortized: the
 *  usage it covers is billed 0. */
function commitmentSource(dateRange: DateRange, opts: CommitmentQueryOptions, tags: readonly TagDimension[] = []): string | null {
  const branches = providerBranchesForRange(opts.providers, dateRange);
  if (branches.length === 0) return null;
  return buildSource({
    dataDir: opts.dataDir,
    tier: 'daily',
    // Only the tags the query reads: a tag with an account fallback joins
    // every row to the org accounts, which no figure here but a split by
    // that tag needs.
    dimensions: { ...opts.dimensions, tags },
    orgAccountsPath: opts.orgAccountsPath,
    providers: branches,
    costMetric: 'effective',
    commitmentColumns: true,
  });
}

function dateRangeWhere(qb: QueryBuilder, dateRange: DateRange): string {
  return `usage_date BETWEEN ${qb.addParam(dateRange.start)} AND ${qb.addParam(dateRange.end)}`;
}

/** A usage row's part in the commitment figures. FOCUS requires
 *  CommitmentDiscountStatus on every usage row a commitment prices, so the
 *  status alone tells covered usage and unused commitment apart; anything else
 *  at the Standard price is on demand. */
const KIND_SQL = `CASE commitment_status WHEN 'Used' THEN 'used' WHEN 'Unused' THEN 'unused' ELSE 'ondemand' END`;

/** The usage rows the figures read: those a commitment priced, and the
 *  on-demand ones. Spot (`Dynamic`) and other pricing is neither. */
const COMMITMENT_USAGE_SQL = `charge_category = 'Usage' AND (commitment_status IN ('Used', 'Unused') OR pricing_category = 'Standard')`;

/** What makes on-demand usage "the kind a commitment covers": the same
 *  provider, service, operation and pricing unit as usage one covered. On AWS
 *  that separates instance hours (`RunInstances`, `Hours`) from the storage
 *  and transfer the same service bills, which no commitment applies to. */
const COVERED_KIND_COLUMNS = 'provider, service_code, operation, pricing_unit';

/** The CTEs every figure is cut from: `usage` (the commitment usage rows of
 *  the range, summed per `lead` and covered kind) and `eligible` (the same
 *  without the on-demand usage of a kind no commitment covered in the range). */
function eligibleUsageCtes(source: string, where: string, lead: string): string {
  return `
    WITH usage AS MATERIALIZED (
      SELECT
        ${lead},
        ${COVERED_KIND_COLUMNS},
        ${KIND_SQL} AS kind,
        SUM(effective_cost) AS effective_cost,
        SUM(contracted_cost) AS contracted_cost
      FROM ${source}
      WHERE ${where} AND ${COMMITMENT_USAGE_SQL}
      GROUP BY ALL
    ),
    covered_kinds AS (
      SELECT DISTINCT ${COVERED_KIND_COLUMNS} FROM usage WHERE kind = 'used'
    ),
    eligible AS (
      SELECT * FROM usage
      WHERE kind <> 'ondemand'
         OR (${COVERED_KIND_COLUMNS}) IN (SELECT ${COVERED_KIND_COLUMNS} FROM covered_kinds)
    )`;
}

/** The commitment figures per series bucket and commitment type: rows of
 *  `(bucket, kind, commitment_type, effective_cost, contracted_cost)`, `kind`
 *  one of `used`, `unused`, `ondemand` (whose type is ''). */
export function buildCommitmentSeriesQuery(params: CommitmentsParams, opts: CommitmentQueryOptions): ParameterizedQuery | null {
  const source = commitmentSource(params.dateRange, opts);
  if (source === null) return null;
  const qb = new QueryBuilder();
  const where = dateRangeWhere(qb, params.dateRange);
  // Grouped as a DATE and written as text once per result row: the text of
  // a date is costlier to make and to hash, and this runs per usage row.
  const sql = `${eligibleUsageCtes(source, where, `${usageDateBucketExpr(params.granularity)} AS bucket, commitment_type`)}
    SELECT
      bucket::VARCHAR AS bucket,
      kind,
      commitment_type,
      CAST(SUM(effective_cost) AS DOUBLE) AS effective_cost,
      CAST(SUM(contracted_cost) AS DOUBLE) AS contracted_cost
    FROM eligible
    GROUP BY eligible.bucket, kind, commitment_type
    ORDER BY eligible.bucket, kind, commitment_type
  `.trim();
  return { sql, params: qb.build().params };
}

/** One row per commitment with usage or unused cost in the range, the most
 *  unused first, capped at COMMITMENT_ROW_LIMIT; every row carries the
 *  uncapped count as `commitment_count`.
 *
 *  What a commitment is (its description, meter, service, region, holder)
 *  comes from its purchase lines, read over the whole of the billing periods
 *  the range reads rather than the range's days: AWS writes a reservation's
 *  fee once a month, on the 1st. A commitment with no purchase line there
 *  falls back to its unused lines, which sit on the commitment itself, then
 *  to the usage it covered. The region is taken from the first of those that
 *  exists, empty or not: a savings plan's own lines have none, and the region
 *  of one of the instances it covered is not the plan's. */
export function buildCommitmentListQuery(params: CommitmentsParams, opts: CommitmentQueryOptions): ParameterizedQuery | null {
  const source = commitmentSource(params.dateRange, opts);
  if (source === null) return null;
  const qb = new QueryBuilder();
  const where = dateRangeWhere(qb, params.dateRange);
  const limit = qb.addParam(COMMITMENT_ROW_LIMIT);
  const sql = `
    WITH applied AS (
      SELECT
        provider,
        commitment_id,
        MAX(commitment_type) AS commitment_type,
        COALESCE(SUM(effective_cost) FILTER (commitment_status = 'Used'), 0) AS used_cost,
        COALESCE(SUM(effective_cost) FILTER (commitment_status = 'Unused'), 0) AS unused_cost,
        COALESCE(SUM(contracted_cost) FILTER (commitment_status = 'Used'), 0) AS covered_cost,
        MAX(sku_meter) FILTER (commitment_status = 'Unused') AS own_sku_meter,
        MAX(service) FILTER (commitment_status = 'Unused') AS own_service,
        MAX(region) FILTER (commitment_status = 'Unused') AS own_region,
        MAX(account_id) FILTER (commitment_status = 'Unused') AS own_account_id,
        MAX(account_name) FILTER (commitment_status = 'Unused') AS own_account_name,
        MAX(service) FILTER (commitment_status = 'Used') AS used_service,
        MAX(region) FILTER (commitment_status = 'Used') AS used_region
      FROM ${source}
      WHERE ${where}
        AND charge_category = 'Usage'
        AND commitment_id <> ''
        AND commitment_status IN ('Used', 'Unused')
      GROUP BY provider, commitment_id
    ),
    purchases AS (
      SELECT
        provider,
        commitment_id,
        MAX(description) AS description,
        MAX(sku_meter) AS sku_meter,
        MAX(service) AS service,
        MAX(region) AS region,
        MAX(account_id) AS account_id,
        MAX(account_name) AS account_name
      FROM ${source}
      WHERE charge_category = 'Purchase' AND commitment_id <> ''
      GROUP BY provider, commitment_id
    )
    SELECT
      a.provider,
      a.commitment_id,
      a.commitment_type,
      CAST(a.used_cost AS DOUBLE) AS used_cost,
      CAST(a.unused_cost AS DOUBLE) AS unused_cost,
      CAST(a.covered_cost AS DOUBLE) AS covered_cost,
      COALESCE(p.description, '') AS description,
      COALESCE(NULLIF(p.sku_meter, ''), NULLIF(a.own_sku_meter, ''), '') AS sku_meter,
      COALESCE(NULLIF(p.service, ''), NULLIF(a.own_service, ''), a.used_service, '') AS service,
      COALESCE(p.region, a.own_region, a.used_region, '') AS region,
      COALESCE(p.account_id, a.own_account_id, '') AS account_id,
      COALESCE(p.account_name, a.own_account_name, '') AS account_name,
      CAST(COUNT(*) OVER () AS INTEGER) AS commitment_count
    FROM applied a
    LEFT JOIN purchases p ON p.provider = a.provider AND p.commitment_id = a.commitment_id
    ORDER BY a.unused_cost DESC, a.used_cost DESC, a.commitment_id
    LIMIT ${limit}
  `.trim();
  return { sql, params: qb.build().params };
}

/** Commitment coverage of the usage, split by a dimension: rows of
 *  `(entity, used_cost, covered_cost, uncovered_cost)`, the most eligible
 *  usage first, capped at COMMITMENT_COVERAGE_ROW_LIMIT; every row carries
 *  the uncapped count as `entity_count`. Unused commitment is no entity's
 *  usage and is left out. */
export function buildCommitmentCoverageQuery(params: CommitmentCoverageParams, opts: CommitmentQueryOptions): ParameterizedQuery | null {
  const group = resolveField(params.groupBy, opts.dimensions);
  // A built-in has a `field`; anything else resolveField returns is a tag.
  const groupTag = group.dim !== null && !('field' in group.dim) ? [group.dim] : [];
  const source = commitmentSource(params.dateRange, opts, groupTag);
  if (source === null) return null;
  const qb = new QueryBuilder();
  const where = `${dateRangeWhere(qb, params.dateRange)} AND commitment_status <> 'Unused'`;
  const limit = qb.addParam(COMMITMENT_COVERAGE_ROW_LIMIT);
  const sql = `${eligibleUsageCtes(source, where, `${groupValueSql(group)} AS entity`)}
    SELECT
      entity,
      CAST(COALESCE(SUM(effective_cost) FILTER (kind = 'used'), 0) AS DOUBLE) AS used_cost,
      CAST(COALESCE(SUM(contracted_cost) FILTER (kind = 'used'), 0) AS DOUBLE) AS covered_cost,
      CAST(COALESCE(SUM(contracted_cost) FILTER (kind = 'ondemand'), 0) AS DOUBLE) AS uncovered_cost,
      CAST(COUNT(*) OVER () AS INTEGER) AS entity_count
    FROM eligible
    GROUP BY entity
    ORDER BY SUM(contracted_cost) DESC, entity
    LIMIT ${limit}
  `.trim();
  return { sql, params: qb.build().params };
}
