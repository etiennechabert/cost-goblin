import type {
  CommitmentCoverageResult,
  CommitmentCoverageRow,
  CommitmentRow,
  CommitmentSeriesPoint,
  CommitmentTotals,
  CommitmentTypeTotals,
  CommitmentUsageResult,
  CommitmentUsageTotals,
  CommitmentsResult,
} from '../types/commitments.js';
import type { DateRange } from '../types/query.js';
import { asDateString, asDollars, asEntityRef } from '../types/branded.js';
import { commitmentOffer } from './offer.js';

/** A result row as DuckDB hands it back. */
type QueryRow = Readonly<Record<string, unknown>>;

function num(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'bigint') return Number(v);
  return 0;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function textOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

interface MutableTotals {
  usedCost: number;
  unusedCost: number;
  coveredOnDemandCost: number;
  uncoveredOnDemandCost: number;
}

function emptyTotals(): MutableTotals {
  return { usedCost: 0, unusedCost: 0, coveredOnDemandCost: 0, uncoveredOnDemandCost: 0 };
}

function toTotals(t: MutableTotals): CommitmentTotals {
  return {
    usedCost: asDollars(t.usedCost),
    unusedCost: asDollars(t.unusedCost),
    coveredOnDemandCost: asDollars(t.coveredOnDemandCost),
    uncoveredOnDemandCost: asDollars(t.uncoveredOnDemandCost),
  };
}

/** Adds one `(kind, effective_cost, contracted_cost)` series row to `into`.
 *  Unused commitment covers nothing, so its contracted cost (which AWS sets
 *  to the fee) is not on-demand value. */
function addSeriesRow(into: MutableTotals, kind: string, effective: number, contracted: number): void {
  if (kind === 'used') {
    into.usedCost += effective;
    into.coveredOnDemandCost += contracted;
  } else if (kind === 'unused') {
    into.unusedCost += effective;
  } else if (kind === 'ondemand') {
    into.uncoveredOnDemandCost += contracted;
  }
}

interface SeriesBucket {
  readonly totals: MutableTotals;
  readonly coveredByType: Map<string, number>;
}

/** The label of a commitment whose provider wrote no CommitmentDiscountType. */
export const UNTYPED_COMMITMENT = 'Commitment';

function typeLabel(raw: unknown): string {
  const type = str(raw);
  return type.length > 0 ? type : UNTYPED_COMMITMENT;
}

/** The series, totals and per-type totals of `buildCommitmentSeriesQuery`'s rows. */
export function buildCommitmentSeries(rows: readonly QueryRow[]): Pick<CommitmentsResult, 'totals' | 'byType' | 'series'> {
  const totals = emptyTotals();
  const byType = new Map<string, MutableTotals>();
  const buckets = new Map<string, SeriesBucket>();
  for (const row of rows) {
    const kind = str(row['kind']);
    const effective = num(row['effective_cost']);
    const contracted = num(row['contracted_cost']);
    addSeriesRow(totals, kind, effective, contracted);

    const date = str(row['bucket']);
    let bucket = buckets.get(date);
    if (bucket === undefined) {
      bucket = { totals: emptyTotals(), coveredByType: new Map() };
      buckets.set(date, bucket);
    }
    addSeriesRow(bucket.totals, kind, effective, contracted);

    if (kind === 'ondemand') continue;
    const type = typeLabel(row['commitment_type']);
    let typeTotals = byType.get(type);
    if (typeTotals === undefined) {
      typeTotals = emptyTotals();
      byType.set(type, typeTotals);
    }
    addSeriesRow(typeTotals, kind, effective, contracted);
    if (kind === 'used') bucket.coveredByType.set(type, (bucket.coveredByType.get(type) ?? 0) + contracted);
  }

  const series: CommitmentSeriesPoint[] = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, bucket]) => ({
      date: asDateString(date),
      ...toTotals(bucket.totals),
      coveredByType: Object.fromEntries([...bucket.coveredByType].map(([type, cost]) => [type, asDollars(cost)])),
    }));
  const types: CommitmentTypeTotals[] = [...byType.entries()]
    .map(([type, t]) => ({ type, ...toTotals(t) }))
    .sort((a, b) => (b.usedCost + b.unusedCost) - (a.usedCost + a.unusedCost) || a.type.localeCompare(b.type));
  return { totals: toTotals(totals), byType: types, series };
}

/** The commitments of `buildCommitmentListQuery`'s rows and their uncapped
 *  count. `accountNames` maps an account id to the name the app shows for it;
 *  an id it lacks keeps the name the export gave. */
export function buildCommitmentList(
  rows: readonly QueryRow[],
  accountNames: ReadonlyMap<string, string>,
): Pick<CommitmentsResult, 'commitments' | 'commitmentCount'> {
  const commitments = rows.map((row): CommitmentRow => {
    const accountId = str(row['account_id']);
    const type = typeLabel(row['commitment_type']);
    return {
      provider: str(row['provider']),
      id: str(row['commitment_id']),
      type,
      description: str(row['description']),
      skuMeter: str(row['sku_meter']),
      service: str(row['service']),
      region: str(row['region']),
      accountId,
      accountName: accountNames.get(accountId) ?? str(row['account_name']),
      usedCost: asDollars(num(row['used_cost'])),
      unusedCost: asDollars(num(row['unused_cost'])),
      coveredOnDemandCost: asDollars(num(row['covered_cost'])),
      offer: commitmentOffer(str(row['sku_price_id']), type),
      billedFrom: textOrNull(row['billed_from']),
      endsAt: textOrNull(row['ends_at']),
    };
  });
  return { commitments, commitmentCount: rows[0] === undefined ? 0 : num(rows[0]['commitment_count']) };
}

/** The coverage rows of `buildCommitmentCoverageQuery`'s rows and how many
 *  entities the split has. `entityName` renames an entity for display (an
 *  account id to its name); entities that come out with one name are summed
 *  into one row. Most eligible usage first. */
export function buildCommitmentCoverage(
  rows: readonly QueryRow[],
  entityName: (entity: string) => string = e => e,
): Pick<CommitmentCoverageResult, 'rows' | 'entityCount'> {
  const merged = new Map<string, { used: number; covered: number; uncovered: number }>();
  for (const row of rows) {
    const entity = entityName(str(row['entity']));
    const sums = merged.get(entity) ?? { used: 0, covered: 0, uncovered: 0 };
    sums.used += num(row['used_cost']);
    sums.covered += num(row['covered_cost']);
    sums.uncovered += num(row['uncovered_cost']);
    merged.set(entity, sums);
  }
  const coverage = [...merged.entries()]
    .sort(([a, x], [b, y]) => (y.covered + y.uncovered) - (x.covered + x.uncovered) || a.localeCompare(b))
    .map(([entity, sums]): CommitmentCoverageRow => ({
      entity: asEntityRef(entity),
      usedCost: asDollars(sums.used),
      coveredOnDemandCost: asDollars(sums.covered),
      uncoveredOnDemandCost: asDollars(sums.uncovered),
    }));
  // The query counts what it grouped, before its cap. When it returned every
  // group, the count is of the rows shown, which a shared name has merged.
  const grouped = rows[0] === undefined ? 0 : num(rows[0]['entity_count']);
  return { rows: coverage, entityCount: grouped > rows.length ? grouped : coverage.length };
}

function usageTotals(t: CommitmentTotals): CommitmentUsageTotals {
  return { usedCost: t.usedCost, coveredOnDemandCost: t.coveredOnDemandCost, uncoveredOnDemandCost: t.uncoveredOnDemandCost };
}

/** The series and totals of `buildCommitmentUsageQuery`'s rows. */
export function buildCommitmentUsage(rows: readonly QueryRow[]): Pick<CommitmentUsageResult, 'totals' | 'series'> {
  const { totals, series } = buildCommitmentSeries(rows);
  return {
    totals: usageTotals(totals),
    series: series.map(p => ({ date: p.date, ...usageTotals(p), coveredByType: p.coveredByType })),
  };
}

/** What a commitment usage query answers when there is nothing to read. */
export function emptyCommitmentUsageResult(dateRange: DateRange): CommitmentUsageResult {
  return { dateRange, totals: usageTotals(toTotals(emptyTotals())), series: [] };
}

/** What a commitments query answers when there is nothing to read. */
export function emptyCommitmentsResult(dateRange: DateRange): CommitmentsResult {
  return { dateRange, totals: toTotals(emptyTotals()), byType: [], series: [], commitments: [], commitmentCount: 0 };
}
