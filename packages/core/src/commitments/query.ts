import type { DimensionsConfig, TagDimension } from '../types/config.js';
import type { CommitmentCoverageParams, CommitmentsParams, SavingsPlanKind } from '../types/commitments.js';
import { COMMITMENT_COVERAGE_ROW_LIMIT, COMMITMENT_ROW_LIMIT, UNUSED_COST_FLOOR } from '../types/commitments.js';
import type { DateRange, FilterMap, Granularity } from '../types/query.js';
import { asDimensionId } from '../types/branded.js';
import {
  buildFilterClauses,
  buildSource,
  groupValueSql,
  providerBranchesForRange,
  resolveField,
  usageDateBucketExpr,
} from '../query/builder.js';
import type { ProviderSourceSpec, ResolvedDimension } from '../query/builder.js';
import { QueryBuilder, type ParameterizedQuery } from '../query/parameterized.js';
import { namesShortDescription } from '../query/short-description.js';
import { savingsPlanKindSpec } from './plan-kinds.js';

/** What a commitment query reads from: the raw files, the daily ones unless a
 *  series is asked for by the hour. The rollup holds neither the contracted
 *  cost nor the commitment a row belongs to. `providers` are those of the tier
 *  the query reads (`commitmentTier`). */
export interface CommitmentQueryOptions {
  readonly dataDir: string;
  readonly dimensions: DimensionsConfig;
  readonly orgAccountsPath?: string | undefined;
  readonly providers: readonly ProviderSourceSpec[];
  /** Account display names to the ids they stand for: a filter on the
   *  account dimension carries the names the coverage split shows. */
  readonly accountReverseMap?: ReadonlyMap<string, readonly string[]> | undefined;
}

/** The commitment source for the range, null when no provider has a billing
 *  period on disk holding a day of it: there is nothing to read, and a glob
 *  matching no file fails the query. The effective cost is read whatever the
 *  cost scope's metric, since a commitment's cost only exists amortized: the
 *  usage it covers is billed 0. */
function commitmentSource(
  dateRange: DateRange,
  opts: CommitmentQueryOptions,
  tags: readonly TagDimension[] = [],
  shortDescription = false,
  tier: CommitmentTier = 'daily',
): string | null {
  const branches = providerBranchesForRange(opts.providers, dateRange);
  if (branches.length === 0) return null;
  return buildSource({
    dataDir: opts.dataDir,
    tier,
    // Only the tags the query reads: a tag with an account fallback joins
    // every row to the org accounts, which no figure here but a split by
    // that tag needs.
    dimensions: { ...opts.dimensions, tags },
    orgAccountsPath: opts.orgAccountsPath,
    providers: branches,
    costMetric: 'effective',
    commitmentColumns: true,
    // Likewise the short description, which is a join over every row's
    // description: only a split by it reads the column.
    shortDescription,
  });
}

/** The tier a commitments series of `granularity` reads, whose providers the
 *  caller passes in `CommitmentQueryOptions`: the hourly files for a series by
 *  the hour, the daily ones for any other. */
export type CommitmentTier = 'daily' | 'hourly';

export function commitmentTier(granularity: Granularity | undefined): CommitmentTier {
  return granularity === 'hourly' ? 'hourly' : 'daily';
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

/** Spot usage: priced by the market (`Dynamic`), by no commitment. It is read
 *  beside the commitment figures and is in none of them: no commitment can
 *  cover it, so it is neither eligible usage nor a gap in coverage. */
const SPOT_ROW_SQL = `pricing_category = 'Dynamic' AND commitment_status NOT IN ('Used', 'Unused')`;
const SPOT_USAGE_SQL = `charge_category = 'Usage' AND ${SPOT_ROW_SQL}`;

/** `KIND_SQL` over rows that may be spot usage: theirs is 'spot'. */
const KIND_OR_SPOT_SQL = `CASE WHEN ${SPOT_ROW_SQL} THEN 'spot' ELSE ${KIND_SQL} END`;

/** A spot row's on-demand worth: its list price, its contracted cost being
 *  the spot price. Never nearer zero than what it cost: AWS lists no price
 *  for Fargate Spot. A row a correction took below zero is worth its list
 *  price below zero, and so takes back all that the row it corrects added:
 *  the greater of the two would leave the difference standing as usage. */
const SPOT_ON_DEMAND_SQL = `CASE WHEN effective_cost < 0 THEN LEAST(list_cost, effective_cost) ELSE GREATEST(list_cost, effective_cost) END`;

/** What a usage row is worth on demand, where spot rows are read. */
const ON_DEMAND_OR_SPOT_SQL = `CASE WHEN ${SPOT_ROW_SQL} THEN ${SPOT_ON_DEMAND_SQL} ELSE contracted_cost END`;

/** What makes on-demand usage "the kind a commitment covers": the same
 *  provider, service, operation and pricing unit as usage one covered. On AWS
 *  that separates instance hours (`RunInstances`, `Hours`) from the storage
 *  and transfer the same service bills, which no commitment applies to. */
const COVERED_KIND_COLUMNS = 'provider, service_code, operation, pricing_unit';

/** The tag a resolved dimension reads, none for a built-in (which has a
 *  `field`): the source only carries the tags it is asked for. */
function tagOf(resolved: ResolvedDimension): readonly TagDimension[] {
  return resolved.dim !== null && !('field' in resolved.dim) ? [resolved.dim] : [];
}

/** Usage filters, as SQL over the commitment source. */
interface UsageScope {
  /** The tags the filters read, for the source to carry. */
  readonly tags: readonly TagDimension[];
  /** True on the rows every filter keeps; null when there is no filter. */
  readonly condition: string | null;
}

/** The scope `filters` cut the usage to. The condition is a column of the
 *  rows and not a WHERE on the source. The kinds of usage a commitment covers
 *  are read from all of them (`eligibleUsageCtes`), so on-demand usage of a
 *  kind covered only outside the filter stays eligible, as it is in the
 *  unfiltered figures. And a commitment's unused cost is worked out from
 *  every row it paid for (`ledgerCtes`), whatever the filter keeps of them.
 *  Ids resolve through `resolveField` and values are bound, as on the cost
 *  pages (`buildFilterClauses`). */
function usageScope(filters: FilterMap | undefined, opts: CommitmentQueryOptions, qb: QueryBuilder): UsageScope {
  if (filters === undefined) return { tags: [], condition: null };
  const clauses = buildFilterClauses(filters, opts.dimensions, opts.accountReverseMap, qb);
  if (clauses.length === 0) return { tags: [], condition: null };
  const tags = new Set<TagDimension>();
  for (const [id, values] of Object.entries(filters)) {
    if (values === undefined || values.length === 0) continue;
    for (const tag of tagOf(resolveField(asDimensionId(id), opts.dimensions))) tags.add(tag);
  }
  const every = clauses.map(c => `(${c})`).join(' AND ');
  // A tag the resource lacks is NULL, and so is a comparison with it.
  return { tags: [...tags], condition: `COALESCE(${every}, FALSE)` };
}

/** The scope as a column for a ledger's `lines` to carry, '' with no filter. */
function scopeColumnSql(scope: UsageScope): string {
  return scope.condition === null ? '' : `, ${scope.condition} AS in_scope`;
}

/** The `scope` CTE, over a ledger's `lines` that carry `in_scope`: per
 *  commitment, the share of its unused cost the filters keep. Unused
 *  commitment is no row of usage, so no filter on usage matches it. It
 *  follows what the commitment paid for: the share of its used cost in the
 *  range that is in scope. Shares of filters that split the usage add up to
 *  1, so the unused cost they keep adds up to the whole, and a commitment's
 *  utilization is the same under each. A commitment that paid for nothing in
 *  the range has no use to follow: its own unused line stands for it, in
 *  scope (a reservation's names its service, region and holder) or not. */
function scopeCte(start: string, end: string): string {
  const used = `kind = 'used' AND usage_date BETWEEN ${start} AND ${end}`;
  return `
    scope AS (
      SELECT
        provider,
        commitment_id,
        CASE
          WHEN COALESCE(SUM(effective_cost) FILTER (${used}), 0) > 0
            THEN LEAST(GREATEST(COALESCE(SUM(effective_cost) FILTER (${used} AND in_scope), 0) / SUM(effective_cost) FILTER (${used}), 0), 1)
          WHEN COALESCE(bool_or(in_scope) FILTER (kind = 'unused'), FALSE) THEN 1
          ELSE 0
        END AS share
      FROM lines
      GROUP BY provider, commitment_id
    )`;
}

/** The CTEs the coverage split is cut from: `usage` (the commitment usage rows
 *  of the range, summed per `lead` and covered kind) and `eligible` (the same
 *  without the on-demand usage of a kind no commitment covered in the range).
 *  `first` are CTEs `lead` reads, each ending in a comma. */
function eligibleUsageCtes(source: string, where: string, lead: string, first?: string): string {
  return `
    WITH ${first ?? ''}usage AS MATERIALIZED (
      SELECT
        ${lead},
        ${COVERED_KIND_COLUMNS},
        ${KIND_OR_SPOT_SQL} AS kind,
        SUM(effective_cost) AS effective_cost,
        SUM(contracted_cost) AS contracted_cost
      FROM ${source}
      WHERE ${where} AND (${COMMITMENT_USAGE_SQL} OR ${SPOT_USAGE_SQL})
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

/** A fee line billed again each period, as AWS bills a reservation's by the
 *  month and a savings plan's by the day. A fee paid once says nothing of how
 *  long its commitment runs. */
const RECURRING_FEE_SQL = `charge_category = 'Purchase' AND charge_frequency = 'Recurring'`;

/** What a commitment's lines say about it, kept per ledger line for the list. */
const DESCRIBING_COLUMNS = `,
        MIN(CASE WHEN ${RECURRING_FEE_SQL} THEN charge_start END) AS fee_start,
        MAX(CASE WHEN ${RECURRING_FEE_SQL} THEN charge_end END) AS fee_end,
        MAX(CASE WHEN commitment_id <> '' AND commitment_status <> 'Used' THEN NULLIF(sku_price_id, '') END) AS sku_price_id,
        MAX(CASE WHEN charge_category = 'Purchase' THEN description END) AS description,
        MAX(CASE WHEN commitment_status IS DISTINCT FROM 'Used' THEN sku_meter END) AS sku_meter,
        MAX(service) AS service,
        MAX(region) AS region,
        MAX(CASE WHEN commitment_status IS DISTINCT FROM 'Used' THEN account_id END) AS account_id,
        MAX(CASE WHEN commitment_status IS DISTINCT FROM 'Used' THEN account_name END) AS account_name`;

/** The share of the fee accrued under which an unused part is float residue
 *  (the fee less itself) and not idle time: a running line's, of the fee
 *  accrued so far, and a day's, of the fee accrued that day (`hourCtes`). */
const UNUSED_NOISE = '1e-9';

interface LedgerOptions {
  /** `$n` placeholders of the range's first and last day. */
  readonly start: string;
  readonly end: string;
  /** Columns the on-demand and covered usage is kept apart by, beyond the day. */
  readonly usageColumns: string;
  /** Also read the purchase lines, and what every line says about its commitment. */
  readonly describe: boolean;
  /** Also read the range's spot usage, as rows of kind 'spot' whose
   *  `contracted_cost` is their on-demand worth (`ON_DEMAND_OR_SPOT_SQL`).
   *  A series by the hour reads it in `hour_lines` instead. */
  readonly spot?: boolean;
}

/** The CTEs the series and the list are cut from: `lines`, one scan of the
 *  source summed per day and commitment, and `unused`, the unused commitment
 *  cost per commitment and day of the range.
 *
 *  A provider does not date unused commitment by the day. AWS writes a
 *  reservation's as one line per billing period, dated to the period's start,
 *  and while the period runs that line also holds the fee of the days not
 *  billed yet: what the commitment paid for usage plus its unused line is the
 *  period's whole fee from the first day on. A savings plan gets a line per
 *  day, the days ahead included. Summing the lines dated inside a range would
 *  count a month of reservations or none, and call the rest of a running
 *  month unused. So each unused line is worked out over its charge period:
 *
 *  - Its commitment's fee for the period is the line plus what the commitment
 *    paid for usage in it (`fees`); the fee accrues evenly over the period.
 *  - Only days the export has usage through count (`reported`): per provider,
 *    the last full day of the range that an hourly or daily used or on-demand
 *    row reaches the end of. (A row for a month of storage ends with the
 *    month, whatever day the export was written.) On a later day nothing is
 *    known to be unused yet.
 *  - A line whose period is reported whole keeps its own cost, exactly. One
 *    still running is worth the fee accrued so far less the usage paid so far.
 *  - That amount is put on the days by where the idle part falls: the fee
 *    accrued on a day less the usage paid that day (`line_days`). A line with
 *    no idle day (it cost nothing, or less) goes on its days by their length
 *    instead, never by the fee accrued: for a commitment that cost nothing
 *    that share is 0 / 0, which DuckDB reads as NaN, and one NaN makes the
 *    SUM of its whole bucket NaN.
 *
 *  Commitment rows are read over the whole billing periods the range touches
 *  (a line's period starts before the range does); on-demand rows only over
 *  the range. Rows of `lines` outside the range are for `unused` alone. */
function ledgerCtes(source: string, opts: LedgerOptions): string {
  const inRange = `usage_date BETWEEN ${opts.start} AND ${opts.end}`;
  const spot = opts.spot === true;
  const usageKind = spot ? KIND_OR_SPOT_SQL : KIND_SQL;
  const kind = opts.describe ? `CASE WHEN charge_category = 'Purchase' THEN 'purchase' ELSE ${usageKind} END` : usageKind;
  const usageRows = spot ? `(${COMMITMENT_USAGE_SQL} OR ${SPOT_USAGE_SQL})` : COMMITMENT_USAGE_SQL;
  const rows = `${usageRows} AND (commitment_status IN ('Used', 'Unused') OR ${inRange})`;
  const where = opts.describe ? `(${rows}) OR (charge_category = 'Purchase' AND commitment_id <> '')` : rows;
  const line = 'provider, commitment_id, commitment_type, line_start, line_end';
  // The seconds of a day that fall in its line's charge period: never 0, a
  // line's days being those its period reaches into.
  const daySeconds = '(epoch(LEAST(d.line_end, d.day + INTERVAL 1 DAY)) - epoch(GREATEST(d.line_start, CAST(d.day AS TIMESTAMP))))';
  return `
    WITH lines AS MATERIALIZED (
      SELECT
        provider,
        usage_date,
        ${kind} AS kind,
        commitment_id,
        commitment_type${opts.usageColumns},
        CASE WHEN commitment_status = 'Unused' THEN charge_start END AS line_start,
        CASE WHEN commitment_status = 'Unused' THEN charge_end END AS line_end,
        MAX(CASE WHEN charge_end <= charge_start + INTERVAL 1 DAY THEN charge_end END) AS reported_until,
        SUM(effective_cost) AS effective_cost,
        SUM(${spot ? ON_DEMAND_OR_SPOT_SQL : 'contracted_cost'}) AS contracted_cost${opts.describe ? DESCRIBING_COLUMNS : ''}
      FROM ${source}
      WHERE ${where}
      GROUP BY ALL
    ),
    reported AS (
      SELECT provider, CAST(MAX(reported_until) AS DATE) - 1 AS last_full_day
      FROM lines
      WHERE kind IN ('used', 'ondemand') AND ${inRange}
      GROUP BY provider
    ),
    used_days AS (
      SELECT provider, commitment_id, usage_date, SUM(effective_cost) AS used_cost
      FROM lines
      WHERE kind = 'used' AND commitment_id <> ''
      GROUP BY ALL
    ),
    unused_lines AS (
      SELECT ${line}, SUM(effective_cost) AS line_cost
      FROM lines
      WHERE kind = 'unused'
      GROUP BY ALL
    ),
    fees AS (
      SELECT
        ${line.split(', ').map(c => `u.${c}`).join(', ')},
        ANY_VALUE(u.line_cost) AS line_cost,
        ANY_VALUE(u.line_cost) + COALESCE(SUM(p.used_cost), 0) AS fee,
        ANY_VALUE(r.last_full_day) AS last_full_day
      FROM unused_lines u
      JOIN reported r ON r.provider = u.provider
      LEFT JOIN used_days p
        ON p.provider = u.provider
       AND p.commitment_id = u.commitment_id
       AND p.usage_date >= CAST(u.line_start AS DATE)
       AND p.usage_date < u.line_end
      GROUP BY ${line.split(', ').map(c => `u.${c}`).join(', ')}
    ),
    line_dates AS (
      SELECT
        *,
        CAST(unnest(generate_series(
          CAST(CAST(line_start AS DATE) AS TIMESTAMP),
          CAST(LEAST(CAST(line_end - INTERVAL 1 MICROSECOND AS DATE), last_full_day) AS TIMESTAMP),
          INTERVAL 1 DAY
        )) AS DATE) AS day
      FROM fees
    ),
    line_days AS (
      SELECT
        d.*,
        ${daySeconds} AS day_seconds,
        d.fee * ${daySeconds}
          / (epoch(d.line_end) - epoch(d.line_start)) AS accrued,
        COALESCE(p.used_cost, 0) AS used_cost
      FROM line_dates d
      LEFT JOIN used_days p
        ON p.provider = d.provider AND p.commitment_id = d.commitment_id AND p.usage_date = d.day
    ),
    line_totals AS (
      SELECT
        *,
        GREATEST(accrued - used_cost, 0) AS idle,
        SUM(GREATEST(accrued - used_cost, 0)) OVER line AS idle_total,
        SUM(accrued) OVER line AS accrued_total,
        SUM(used_cost) OVER line AS used_total,
        SUM(day_seconds) OVER line AS seconds_total
      FROM line_days
      WINDOW line AS (PARTITION BY ${line})
    ),
    line_unused AS (
      SELECT
        *,
        CASE
          WHEN CAST(line_end - INTERVAL 1 MICROSECOND AS DATE) <= last_full_day THEN line_cost
          WHEN accrued_total - used_total > ${UNUSED_NOISE} * accrued_total THEN accrued_total - used_total
          ELSE 0
        END * CASE WHEN idle_total > 0 THEN idle / idle_total ELSE day_seconds / seconds_total END AS unused_cost
      FROM line_totals
      WHERE day BETWEEN ${opts.start} AND ${opts.end}
    ),
    unused AS (
      SELECT provider, commitment_id, commitment_type, day AS usage_date, unused_cost FROM line_unused
    )`;
}

/** The CTEs a series by the hour adds to the ledger's, read off the hourly
 *  files: `hour_lines`, the range's covered and on-demand usage per hour, and
 *  `hour_unused`, the unused commitment cost per commitment and hour.
 *
 *  An hour's unused cost is its day's, from the ledger, put on the hours of
 *  that day by where the idle part falls: the fee accrued in an hour less the
 *  usage the commitment paid in it. So a day's hours add up to the day the
 *  daily series shows, and a savings plan's line of one hour stays on its
 *  hour. Only a commitment's idle days are looked at by the hour
 *  (`idle_days`): a row per commitment and hour of the periods read is
 *  millions of them on a large export, more than the query engine's memory
 *  holds, and most commitments are used in full. A day is idle when its
 *  unused cost is more than float residue (`UNUSED_NOISE`): on a day used in
 *  full, the fee accrued less the usage paid comes out a hair above zero
 *  about every other time, and the ledger gives such a day that hair of the
 *  line. Kept, those days put half the month of every commitment with one
 *  idle hour back in the hourly read. `hour_lines` keeps the commitment of a
 *  covered row for the idle days alone, and of the on-demand usage only the
 *  kinds a commitment covered in the range (`covered_kinds`, from the
 *  ledger's `lines`, which must keep them apart): an hour then has a handful
 *  of rows, where every kind of usage the account runs would make hundreds.
 *  `scopeColumn` is the filters' `, <condition> AS in_scope`, '' with none. */
function hourCtes(source: string, start: string, end: string, scopeColumn: string): string {
  const day = 'provider, commitment_id, commitment_type, line_start, line_end, day';
  // The seconds of an hour that fall in its line's charge period.
  const hourSeconds = '(epoch(LEAST(h.line_end, h.slot + INTERVAL 1 HOUR)) - epoch(GREATEST(h.line_start, h.slot)))';
  return `
    idle_days AS MATERIALIZED (
      SELECT ${day}, fee, unused_cost FROM line_unused WHERE abs(unused_cost) > ${UNUSED_NOISE} * abs(accrued)
    ),
    covered_kinds AS MATERIALIZED (
      SELECT DISTINCT ${COVERED_KIND_COLUMNS} FROM lines WHERE kind = 'used' AND usage_date BETWEEN ${start} AND ${end}
    ),
    hour_lines AS MATERIALIZED (
      SELECT
        provider,
        date_trunc('hour', usage_hour) AS usage_slot,
        ${KIND_OR_SPOT_SQL} AS kind,
        CASE
          WHEN (provider, commitment_id, usage_date) IN (SELECT provider, commitment_id, day FROM idle_days) THEN commitment_id
          ELSE ''
        END AS commitment_id,
        commitment_type${scopeColumn},
        SUM(effective_cost) AS effective_cost,
        SUM(${ON_DEMAND_OR_SPOT_SQL}) AS contracted_cost
      FROM ${source}
      WHERE usage_date BETWEEN ${start} AND ${end} AND (
        ${SPOT_USAGE_SQL}
        OR (${COMMITMENT_USAGE_SQL} AND commitment_status <> 'Unused'
          AND (commitment_status = 'Used' OR (${COVERED_KIND_COLUMNS}) IN (SELECT ${COVERED_KIND_COLUMNS} FROM covered_kinds))))
      GROUP BY ALL
    ),
    used_hours AS (
      SELECT provider, commitment_id, usage_slot, SUM(effective_cost) AS used_cost
      FROM hour_lines
      WHERE kind = 'used' AND commitment_id <> ''
      GROUP BY ALL
    ),
    idle_slots AS (
      SELECT
        *,
        unnest(generate_series(
          GREATEST(date_trunc('hour', line_start), CAST(day AS TIMESTAMP)),
          LEAST(date_trunc('hour', line_end - INTERVAL 1 MICROSECOND), CAST(day AS TIMESTAMP) + INTERVAL 23 HOUR),
          INTERVAL 1 HOUR
        )) AS slot
      FROM idle_days
    ),
    idle_hours AS (
      SELECT
        h.*,
        ${hourSeconds} AS hour_seconds,
        GREATEST(h.fee * ${hourSeconds} / (epoch(h.line_end) - epoch(h.line_start)) - COALESCE(p.used_cost, 0), 0) AS idle
      FROM idle_slots h
      LEFT JOIN used_hours p
        ON p.provider = h.provider AND p.commitment_id = h.commitment_id AND p.usage_slot = h.slot
    ),
    hour_unused AS (
      SELECT
        provider,
        commitment_id,
        commitment_type,
        slot AS usage_slot,
        unused_cost * CASE
          WHEN SUM(idle) OVER line_day > 0 THEN idle / SUM(idle) OVER line_day
          ELSE hour_seconds / SUM(hour_seconds) OVER line_day
        END AS unused_cost
      FROM idle_hours
      WINDOW line_day AS (PARTITION BY ${day})
    )`;
}

/** The commitment figures per series bucket and commitment type: rows of
 *  `(bucket, kind, commitment_type, effective_cost, contracted_cost)`, `kind`
 *  one of `used`, `unused`, `ondemand` and `spot` (the last two with type '').
 *  A spot row's `contracted_cost` is its on-demand worth, at list price. A
 *  series by the hour reads the hourly files (`opts.providers` are then that tier's); its
 *  buckets read `YYYY-MM-DD HH:00`, as the cost pages' hourly ones do.
 *  `params.filters` keep the usage rows they match, and of each commitment's
 *  unused cost the share `scopeCte` gives it. */
export function buildCommitmentSeriesQuery(params: CommitmentsParams, opts: CommitmentQueryOptions): ParameterizedQuery | null {
  const hourly = commitmentTier(params.granularity) === 'hourly';
  const qb = new QueryBuilder();
  const start = qb.addParam(params.dateRange.start);
  const end = qb.addParam(params.dateRange.end);
  const scope = usageScope(params.filters, opts, qb);
  const filtered = scope.condition !== null;
  const scopeColumn = scopeColumnSql(scope);
  const source = commitmentSource(params.dateRange, opts, scope.tags, namesShortDescription([scopeColumn]), hourly ? 'hourly' : 'daily');
  if (source === null) return null;
  const ledger = ledgerCtes(source, { start, end, usageColumns: `, service_code, operation, pricing_unit${scopeColumn}`, describe: false, spot: !hourly });
  const inScope = filtered ? ' AND in_scope' : '';
  const hoursInScope = filtered ? ' WHERE in_scope' : '';
  const scopeCtes = filtered ? `${scopeCte(start, end)},` : '';
  // The unused cost per bucket, each commitment's cut to the share in scope.
  const unusedFrom = (table: string): string => (filtered
    ? `u.unused_cost * s.share AS effective_cost, 0 AS contracted_cost FROM ${table} u JOIN scope s ON s.provider = u.provider AND s.commitment_id = u.commitment_id WHERE s.share > 0`
    : `u.unused_cost AS effective_cost, 0 AS contracted_cost FROM ${table} u`);
  // By the hour the ledger gives the unused cost per day and the kinds of
  // usage the commitments covered, and the usage is read again by the hour.
  const figures = hourly
    ? `${hourCtes(source, start, end, scopeColumn)},
    figures AS (
      SELECT usage_slot, kind, commitment_type, effective_cost, contracted_cost FROM hour_lines${hoursInScope}
      UNION ALL
      SELECT u.usage_slot, 'unused' AS kind, u.commitment_type, ${unusedFrom('hour_unused')}
    )`
    : `
    usage AS (
      SELECT * FROM lines WHERE kind IN ('used', 'ondemand', 'spot') AND usage_date BETWEEN ${start} AND ${end}
    ),
    covered_kinds AS (
      SELECT DISTINCT ${COVERED_KIND_COLUMNS} FROM usage WHERE kind = 'used'
    ),
    figures AS (
      SELECT usage_date, kind, commitment_type, effective_cost, contracted_cost FROM usage
      WHERE (kind IN ('used', 'spot')
         OR (${COVERED_KIND_COLUMNS}) IN (SELECT ${COVERED_KIND_COLUMNS} FROM covered_kinds))${inScope}
      UNION ALL
      SELECT u.usage_date, 'unused' AS kind, u.commitment_type, ${unusedFrom('unused')}
    )`;
  // Grouped as a DATE (an hour: as a TIMESTAMP) and written as text once per
  // result row: the text of a date is costlier to make and to hash.
  const bucket = hourly ? 'usage_slot' : usageDateBucketExpr(params.granularity);
  const bucketText = hourly ? "strftime(bucket, '%Y-%m-%d %H:00')" : 'bucket::VARCHAR';
  const sql = `${ledger},${scopeCtes}${figures},
    bucketed AS (
      SELECT ${bucket} AS bucket, kind, commitment_type, effective_cost, contracted_cost FROM figures
    )
    SELECT
      ${bucketText} AS bucket,
      kind,
      commitment_type,
      CAST(SUM(effective_cost) AS DOUBLE) AS effective_cost,
      CAST(SUM(contracted_cost) AS DOUBLE) AS contracted_cost
    FROM bucketed
    GROUP BY bucketed.bucket, kind, commitment_type
    ORDER BY bucketed.bucket, kind, commitment_type
  `.trim();
  return { sql, params: qb.build().params };
}

/** One row per commitment with usage or unused cost in the range, the most
 *  unused first, capped at COMMITMENT_ROW_LIMIT; every row carries the
 *  uncapped count as `commitment_count`. Under `params.filters` the
 *  commitments are those the filters keep a share of (`scopeCte`), each with
 *  its whole figures: a commitment's utilization is of all it paid for. When
 *  a fee ended is still told from every commitment of the provider.
 *
 *  What a commitment is (its description, meter, service, region, holder)
 *  comes from its purchase lines, read over the whole of the billing periods
 *  the range reads rather than the range's days: AWS writes a reservation's
 *  fee once a month, on the 1st. A commitment with no purchase line there
 *  falls back to its unused lines, which sit on the commitment itself, then
 *  to the usage it covered. The region is taken from the first of those that
 *  exists, empty or not: a savings plan's own lines have none, and the region
 *  of one of the instances it covered is not the plan's.
 *
 *  A provider's export has no column for when a commitment ends. What says a
 *  commitment has ended is its recurring fee: AWS bills a reservation's once a
 *  month over the part of the month the reservation runs, so the fee line of
 *  its last month stops at the second it expired (or was exchanged or sold),
 *  and it has no line the month after. `ends_at` is the last minute a
 *  commitment's fee is billed for, when the fee of another commitment of the
 *  provider is billed later in the periods read and no usage drew on this one
 *  after that minute. With nothing billed later to tell it by (a provider's
 *  only commitment, the last month read), a fee that stopped reads as one
 *  still running. `billed_from` is the first minute of the fee, when the
 *  periods read hold it: a fee that starts with a month was already running.
 *  Both come out as `YYYY-MM-DD HH:MM`, in UTC. */
export function buildCommitmentListQuery(params: CommitmentsParams, opts: CommitmentQueryOptions): ParameterizedQuery | null {
  const qb = new QueryBuilder();
  const start = qb.addParam(params.dateRange.start);
  const end = qb.addParam(params.dateRange.end);
  const limit = qb.addParam(COMMITMENT_ROW_LIMIT);
  const scope = usageScope(params.filters, opts, qb);
  const filtered = scope.condition !== null;
  const scopeColumn = scopeColumnSql(scope);
  const source = commitmentSource(params.dateRange, opts, scope.tags, namesShortDescription([scopeColumn]));
  if (source === null) return null;
  const usedInRange = `kind = 'used' AND usage_date BETWEEN ${start} AND ${end}`;
  const scopeCtes = filtered ? `${scopeCte(start, end)},` : '';
  // The list under a filter: the commitments with a share of their use in
  // scope. `share` also weighs the unused cost summed below, as in the series.
  const scoped = filtered ? 'JOIN scope s ON s.provider = l.provider AND s.commitment_id = l.commitment_id WHERE s.share > 0' : '';
  const scopedUnused = filtered ? 'l.unused_cost * s.share' : 'l.unused_cost';
  // Ended on or before the last day read, as the page's "Show ended" has it.
  const ended = `l.ends_at IS NOT NULL AND substr(l.ends_at, 1, 10) <= CAST(${end} AS VARCHAR)`;
  const sql = `${ledgerCtes(source, { start, end, usageColumns: scopeColumn, describe: true })},${scopeCtes}
    applied AS (
      SELECT
        provider,
        commitment_id,
        MAX(commitment_type) AS commitment_type,
        COUNT(*) FILTER (${usedInRange}) AS used_lines,
        COALESCE(SUM(effective_cost) FILTER (${usedInRange}), 0) AS used_cost,
        COALESCE(SUM(contracted_cost) FILTER (${usedInRange}), 0) AS covered_cost,
        MIN(fee_start) FILTER (kind = 'purchase') AS fee_start,
        MAX(fee_end) FILTER (kind = 'purchase') AS fee_end,
        MAX(usage_date) FILTER (kind = 'used') AS last_used_day,
        MAX(sku_price_id) FILTER (kind = 'purchase') AS bought_price_id,
        MAX(sku_price_id) FILTER (kind = 'unused') AS own_price_id,
        MAX(description) FILTER (kind = 'purchase') AS description,
        MAX(sku_meter) FILTER (kind = 'purchase') AS bought_sku_meter,
        MAX(service) FILTER (kind = 'purchase') AS bought_service,
        MAX(region) FILTER (kind = 'purchase') AS bought_region,
        MAX(account_id) FILTER (kind = 'purchase') AS bought_account_id,
        MAX(account_name) FILTER (kind = 'purchase') AS bought_account_name,
        MAX(sku_meter) FILTER (kind = 'unused') AS own_sku_meter,
        MAX(service) FILTER (kind = 'unused') AS own_service,
        MAX(region) FILTER (kind = 'unused') AS own_region,
        MAX(account_id) FILTER (kind = 'unused') AS own_account_id,
        MAX(account_name) FILTER (kind = 'unused') AS own_account_name,
        MAX(service) FILTER (${usedInRange}) AS used_service,
        MAX(region) FILTER (${usedInRange}) AS used_region
      FROM lines
      WHERE commitment_id <> '' AND kind <> 'ondemand'
      GROUP BY provider, commitment_id
    ),
    unused_by AS (
      SELECT provider, commitment_id, SUM(unused_cost) AS unused_cost FROM unused GROUP BY provider, commitment_id
    ),
    listed AS (
    SELECT
      a.provider,
      a.commitment_id,
      a.commitment_type,
      CAST(a.used_cost AS DOUBLE) AS used_cost,
      CAST(COALESCE(u.unused_cost, 0) AS DOUBLE) AS unused_cost,
      CAST(a.covered_cost AS DOUBLE) AS covered_cost,
      COALESCE(a.description, '') AS description,
      COALESCE(NULLIF(a.bought_sku_meter, ''), NULLIF(a.own_sku_meter, ''), '') AS sku_meter,
      COALESCE(NULLIF(a.bought_service, ''), NULLIF(a.own_service, ''), a.used_service, '') AS service,
      COALESCE(a.bought_region, a.own_region, a.used_region, '') AS region,
      COALESCE(a.bought_account_id, a.own_account_id, '') AS account_id,
      COALESCE(a.bought_account_name, a.own_account_name, '') AS account_name,
      COALESCE(a.bought_price_id, a.own_price_id, '') AS sku_price_id,
      CASE WHEN a.fee_start > date_trunc('month', a.fee_start) THEN strftime(a.fee_start, '%Y-%m-%d %H:%M') END AS billed_from,
      CASE
        WHEN a.fee_end < MAX(a.fee_end) OVER (PARTITION BY a.provider)
         AND (a.last_used_day IS NULL OR a.last_used_day <= CAST(a.fee_end - INTERVAL 1 MINUTE AS DATE))
        THEN strftime(a.fee_end - INTERVAL 1 MINUTE, '%Y-%m-%d %H:%M')
      END AS ends_at
    FROM applied a
    LEFT JOIN unused_by u ON u.provider = a.provider AND u.commitment_id = a.commitment_id
    WHERE a.used_lines > 0 OR u.commitment_id IS NOT NULL
    )
    SELECT
      l.*,
      CAST(COUNT(*) OVER () AS INTEGER) AS commitment_count,
      CAST(COALESCE(SUM(${scopedUnused}) OVER (), 0) AS DOUBLE) AS scoped_unused_cost,
      CAST(COALESCE(SUM(${scopedUnused}) FILTER (WHERE ${ended}) OVER (), 0) AS DOUBLE) AS ended_unused_cost,
      CAST(COUNT(*) FILTER (WHERE ${ended} AND ${scopedUnused} >= ${String(UNUSED_COST_FLOOR)}) OVER () AS INTEGER) AS ended_unused_count
    FROM listed l
    ${scoped}
    ORDER BY l.unused_cost DESC, l.used_cost DESC, l.commitment_id
    LIMIT ${limit}
  `.trim();
  return { sql, params: qb.build().params };
}

/** The usage a savings plan of `kind` covers: that of the services AWS lists
 *  for the kind, and whatever a plan of the kind paid for in the billing
 *  periods read. `cte` names the commitments that are such plans, from their
 *  own lines (the fee, the unused part), which carry the plan's service code:
 *  a covered usage row only has the plan's id. */
function planUsage(kind: SavingsPlanKind, source: string, qb: QueryBuilder): { readonly cte: string; readonly condition: string } {
  const spec = savingsPlanKindSpec(kind);
  const planCode = qb.addParam(spec.planServiceCode);
  const codes = spec.serviceCodes.map(code => qb.addParam(code)).join(', ');
  return {
    cte: `plans AS MATERIALIZED (
      SELECT DISTINCT provider, commitment_id FROM ${source}
      WHERE commitment_id <> '' AND service_code = ${planCode} AND (charge_category = 'Purchase' OR commitment_status = 'Unused')
    ),
    `,
    condition: `(service_code IN (${codes}) OR (commitment_status = 'Used' AND (provider, commitment_id) IN (SELECT provider, commitment_id FROM plans)))`,
  };
}

/** Commitment coverage of the usage, split by a dimension: rows of
 *  `(entity, used_cost, covered_cost, uncovered_cost)`, the most eligible
 *  usage first, capped at COMMITMENT_COVERAGE_ROW_LIMIT; every row carries
 *  the uncapped count as `entity_count`, and what the entity's spot usage
 *  cost as `spot_cost` (an entity with spot usage alone has a row for it,
 *  after those with eligible usage). Unused commitment is no entity's
 *  usage and is left out, but for the entity of a plan's own unused line when
 *  `params.plan` asks for a kind of plan: it comes last, with no usage. `params.filters` and `params.plan` keep the usage
 *  they match, after the eligible kinds are read from all of it. */
export function buildCommitmentCoverageQuery(params: CommitmentCoverageParams, opts: CommitmentQueryOptions): ParameterizedQuery | null {
  const group = resolveField(params.groupBy, opts.dimensions);
  const qb = new QueryBuilder();
  const scope = usageScope(params.filters, opts, qb);
  const conditions = scope.condition === null ? [] : [scope.condition];
  const tags = [...new Set([...tagOf(group), ...scope.tags])];
  // What tells the query's shape before its source is built: the short
  // description is read for a split or a filter by it alone.
  const entity = `${groupValueSql(group)} AS entity`;
  const source = commitmentSource(params.dateRange, opts, tags, namesShortDescription([entity, ...conditions]));
  if (source === null) return null;
  const plan = params.plan === undefined ? null : planUsage(params.plan, source, qb);
  if (plan !== null) conditions.push(plan.condition);
  const lead = conditions.length === 0 ? entity : `${entity}, ${conditions.join(' AND ')} AS in_scope`;
  const where = `${dateRangeWhere(qb, params.dateRange)} AND commitment_status <> 'Unused'`;
  const limit = qb.addParam(COMMITMENT_COVERAGE_ROW_LIMIT);
  if (plan !== null) {
    // A plan's own unused line is no usage, but it is what places a plan that
    // paid for nothing: its entity is listed too, with no usage, so that a
    // filter set from this split keeps such a plan's unused cost (scopeCte).
    // Read over the billing periods, not the range: AWS dates the line of a
    // period's unbilled days on the period's first.
    const ownScope = scope.condition === null ? '' : ` AND ${scope.condition}`;
    const sql = `${eligibleUsageCtes(source, where, lead, plan.cte)},
    split AS (
      SELECT
        entity,
        CAST(COALESCE(SUM(effective_cost) FILTER (kind = 'used'), 0) AS DOUBLE) AS used_cost,
        CAST(COALESCE(SUM(contracted_cost) FILTER (kind = 'used'), 0) AS DOUBLE) AS covered_cost,
        CAST(COALESCE(SUM(contracted_cost) FILTER (kind = 'ondemand'), 0) AS DOUBLE) AS uncovered_cost,
        CAST(COALESCE(SUM(effective_cost) FILTER (kind = 'spot'), 0) AS DOUBLE) AS spot_cost
      FROM eligible
      WHERE in_scope
      GROUP BY entity
    ),
    own AS (
      SELECT DISTINCT ${entity}
      FROM ${source}
      WHERE commitment_status = 'Unused' AND (provider, commitment_id) IN (SELECT provider, commitment_id FROM plans)${ownScope}
    ),
    listed AS (
      SELECT * FROM split
      UNION ALL
      SELECT entity, 0, 0, 0, 0 FROM own WHERE entity NOT IN (SELECT entity FROM split)
    )
    SELECT *, CAST(COUNT(*) OVER () AS INTEGER) AS entity_count
    FROM listed
    ORDER BY covered_cost + uncovered_cost DESC, spot_cost DESC, entity
    LIMIT ${limit}
  `.trim();
    return { sql, params: qb.build().params };
  }
  const sql = `${eligibleUsageCtes(source, where, lead)}
    SELECT
      entity,
      CAST(COALESCE(SUM(effective_cost) FILTER (kind = 'used'), 0) AS DOUBLE) AS used_cost,
      CAST(COALESCE(SUM(contracted_cost) FILTER (kind = 'used'), 0) AS DOUBLE) AS covered_cost,
      CAST(COALESCE(SUM(contracted_cost) FILTER (kind = 'ondemand'), 0) AS DOUBLE) AS uncovered_cost,
      CAST(COALESCE(SUM(effective_cost) FILTER (kind = 'spot'), 0) AS DOUBLE) AS spot_cost,
      CAST(COUNT(*) OVER () AS INTEGER) AS entity_count
    FROM eligible
    ${conditions.length === 0 ? '' : 'WHERE in_scope'}
    GROUP BY entity
    ORDER BY COALESCE(SUM(contracted_cost) FILTER (kind <> 'spot'), 0) DESC, spot_cost DESC, entity
    LIMIT ${limit}
  `.trim();
  return { sql, params: qb.build().params };
}
