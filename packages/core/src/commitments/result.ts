import type {
  CommitmentCoverageResult,
  CommitmentCoverageRow,
  CommitmentRow,
  CommitmentSeriesPoint,
  CommitmentTotals,
  CommitmentTypeTotals,
  CommitmentsResult,
  SpotUsage,
} from '../types/commitments.js';
import type { DateRange } from '../types/query.js';
import { asDateString, asDollars, asEntityRef } from '../types/branded.js';
import { NO_SPOT_USAGE } from './metrics.js';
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

interface MutableSpot {
  cost: number;
  onDemandCost: number;
}

function toSpot(s: MutableSpot): SpotUsage {
  return { cost: asDollars(s.cost), onDemandCost: asDollars(s.onDemandCost) };
}

interface SeriesBucket {
  readonly totals: MutableTotals;
  readonly spot: MutableSpot;
  readonly coveredByType: Map<string, number>;
}

/** The label of a commitment whose provider wrote no CommitmentDiscountType. */
export const UNTYPED_COMMITMENT = 'Commitment';

function typeLabel(raw: unknown): string {
  const type = str(raw);
  return type.length > 0 ? type : UNTYPED_COMMITMENT;
}

/** The series, totals and per-type totals of `buildCommitmentSeriesQuery`'s rows. */
export function buildCommitmentSeries(rows: readonly QueryRow[]): Pick<CommitmentsResult, 'totals' | 'spot' | 'byType' | 'series'> {
  const totals = emptyTotals();
  const spot: MutableSpot = { cost: 0, onDemandCost: 0 };
  const byType = new Map<string, MutableTotals>();
  const buckets = new Map<string, SeriesBucket>();
  for (const row of rows) {
    const kind = str(row['kind']);
    const effective = num(row['effective_cost']);
    const contracted = num(row['contracted_cost']);
    const date = str(row['bucket']);
    let bucket = buckets.get(date);
    if (bucket === undefined) {
      bucket = { totals: emptyTotals(), spot: { cost: 0, onDemandCost: 0 }, coveredByType: new Map() };
      buckets.set(date, bucket);
    }
    if (kind === 'spot') {
      // Its contracted cost is its on-demand worth; it is no commitment's.
      for (const sums of [spot, bucket.spot]) {
        sums.cost += effective;
        sums.onDemandCost += contracted;
      }
      continue;
    }
    addSeriesRow(totals, kind, effective, contracted);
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
      spot: toSpot(bucket.spot),
      coveredByType: Object.fromEntries([...bucket.coveredByType].map(([type, cost]) => [type, asDollars(cost)])),
    }));
  const types: CommitmentTypeTotals[] = [...byType.entries()]
    .map(([type, t]) => ({ type, ...toTotals(t) }))
    .sort((a, b) => (b.usedCost + b.unusedCost) - (a.usedCost + a.unusedCost) || a.type.localeCompare(b.type));
  return { totals: toTotals(totals), spot: toSpot(spot), byType: types, series };
}

const NO_ENDED_UNUSED: CommitmentsResult['endedUnused'] = { cost: asDollars(0), count: 0, ofCost: asDollars(0) };

/** The commitments of `buildCommitmentListQuery`'s rows, their uncapped count
 *  and the unused cost on those that ended. `accountNames` maps an account id
 *  to the name the app shows for it; an id it lacks keeps the name the export
 *  gave. */
export function buildCommitmentList(
  rows: readonly QueryRow[],
  accountNames: ReadonlyMap<string, string>,
): Pick<CommitmentsResult, 'commitments' | 'commitmentCount' | 'endedUnused'> {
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
  // The counts are of every commitment, written on each row listed.
  const first = rows[0];
  if (first === undefined) return { commitments, commitmentCount: 0, endedUnused: NO_ENDED_UNUSED };
  return {
    commitments,
    commitmentCount: num(first['commitment_count']),
    endedUnused: {
      cost: asDollars(num(first['ended_unused_cost'])),
      count: num(first['ended_unused_count']),
      ofCost: asDollars(num(first['scoped_unused_cost'])),
    },
  };
}

/** The coverage rows of `buildCommitmentCoverageQuery`'s rows and how many
 *  entities the split has. `entityName` renames an entity for display (an
 *  account id to its name); entities that come out with one name are summed
 *  into one row. Most eligible usage first, then most spot cost, as the query
 *  orders them: an entity with spot usage alone comes before one with nothing
 *  (the entity of a plan's own unused line). */
export function buildCommitmentCoverage(
  rows: readonly QueryRow[],
  entityName: (entity: string) => string = e => e,
): Pick<CommitmentCoverageResult, 'rows' | 'entityCount'> {
  const merged = new Map<string, { used: number; covered: number; uncovered: number; spot: number }>();
  for (const row of rows) {
    const entity = entityName(str(row['entity']));
    const sums = merged.get(entity) ?? { used: 0, covered: 0, uncovered: 0, spot: 0 };
    sums.used += num(row['used_cost']);
    sums.covered += num(row['covered_cost']);
    sums.uncovered += num(row['uncovered_cost']);
    sums.spot += num(row['spot_cost']);
    merged.set(entity, sums);
  }
  const coverage = [...merged.entries()]
    .sort(([a, x], [b, y]) => (y.covered + y.uncovered) - (x.covered + x.uncovered) || y.spot - x.spot || a.localeCompare(b))
    .map(([entity, sums]): CommitmentCoverageRow => ({
      entity: asEntityRef(entity),
      usedCost: asDollars(sums.used),
      coveredOnDemandCost: asDollars(sums.covered),
      uncoveredOnDemandCost: asDollars(sums.uncovered),
      spotCost: asDollars(sums.spot),
    }));
  // The query counts what it grouped, before its cap. When it returned every
  // group, the count is of the rows shown, which a shared name has merged.
  const grouped = rows[0] === undefined ? 0 : num(rows[0]['entity_count']);
  return { rows: coverage, entityCount: grouped > rows.length ? grouped : coverage.length };
}

/** What a commitments query answers when there is nothing to read. */
export function emptyCommitmentsResult(dateRange: DateRange): CommitmentsResult {
  return { dateRange, totals: toTotals(emptyTotals()), spot: NO_SPOT_USAGE, byType: [], series: [], commitments: [], commitmentCount: 0, endedUnused: NO_ENDED_UNUSED };
}
