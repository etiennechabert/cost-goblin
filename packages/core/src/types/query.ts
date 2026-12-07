import type { DateString, DimensionId, Dollars, EntityRef, HourString, TagValue } from './branded.js';
import { asDimensionId, asTagValue } from './branded.js';
import type { WorkspaceCurrency } from './currency.js';

export type Granularity = 'monthly' | 'weekly' | 'daily' | 'hourly';

/**
 * A date range. `start`/`end` are always present and authoritative for whole-day
 * filters. When the user has dragged into a sub-day window on an hourly chart,
 * `startHour`/`endHour` (inclusive on both ends, in `YYYY-MM-DD HH:00:00` form)
 * refine the window to a specific range of hours; query builders use
 * `usage_hour BETWEEN startHour AND endHour` instead of the day-level filter
 * when the granularity is hourly and both fields are set.
 */
export interface DateRange {
  readonly start: DateString;
  readonly end: DateString;
  readonly startHour?: HourString | undefined;
  readonly endHour?: HourString | undefined;
}

export type FilterMap = Readonly<Partial<Record<DimensionId, readonly TagValue[]>>>;

/** A FilterMap from plain dimension ids and values, as an IPC or MCP payload
 *  carries them; none is no filters. An id reaches SQL only through
 *  resolveField, which throws on an unknown one. */
export function toFilterMap(raw: Readonly<Record<string, readonly string[]>> | undefined): FilterMap {
  const filters: Partial<Record<DimensionId, readonly TagValue[]>> = {};
  for (const [id, values] of Object.entries(raw ?? {})) filters[asDimensionId(id)] = values.map(v => asTagValue(v));
  return filters;
}

export interface CostQueryParams {
  readonly groupBy: DimensionId;
  readonly dateRange: DateRange;
  readonly filters: FilterMap;
  readonly granularity?: Granularity | undefined;
  readonly orgNodeValues?: readonly string[] | undefined;
  /** Debug-only: tag identifying which widget/view fired this query,
   *  surfaced in the query log. Not used by SQL builders. */
  readonly origin?: string | undefined;
}

export interface CostRow {
  readonly entity: EntityRef;
  readonly totalCost: Dollars;
  readonly serviceCosts: Readonly<Record<string, Dollars>>;
  readonly isVirtual?: true | undefined;
}

export interface CostResult {
  readonly rows: readonly CostRow[];
  readonly totalCost: Dollars;
  readonly topServices: readonly string[];
  readonly dateRange: DateRange;
}

export interface TrendQueryParams {
  readonly groupBy: DimensionId;
  readonly dateRange: DateRange;
  readonly filters: FilterMap;
  readonly deltaThreshold: Dollars;
  readonly percentThreshold: number;
  readonly origin?: string | undefined;
}

export interface TrendRow {
  readonly entity: EntityRef;
  readonly currentCost: Dollars;
  readonly previousCost: Dollars;
  readonly delta: Dollars;
  readonly percentChange: number;
}

export interface TrendResult {
  readonly increases: readonly TrendRow[];
  readonly savings: readonly TrendRow[];
  readonly totalIncrease: Dollars;
  readonly totalSavings: Dollars;
}

export interface MissingTagsParams {
  readonly dateRange: DateRange;
  readonly filters: FilterMap;
  readonly minCost: Dollars;
  readonly tagDimension: DimensionId;
  readonly origin?: string | undefined;
  /**
   * SQL LIKE patterns whose matching tag values are treated as missing in
   * addition to NULL and empty string. Common backfill placeholders like
   * `unknown-{team}` or `none` are not real tags — counting them as tagged
   * understates the true tagging gap. Pass an empty array to treat all
   * non-null non-empty values as tagged.
   */
  readonly placeholderPatterns?: readonly string[] | undefined;
}

/**
 * Default placeholder patterns used by query_missing_tags when the caller
 * does not specify any. Matches common backfill conventions seen in real
 * tagging pipelines.
 */
export const DEFAULT_PLACEHOLDER_PATTERNS: readonly string[] = [
  'unknown-%',
  'unknown_%',
  'unassigned-%',
  'unassigned_%',
  'none',
  'n/a',
  'tbd',
];

/**
 * Classification of an untagged resource line:
 *   - 'actionable'          → other resources in the same (service, service_category)
 *                             category ARE tagged, so this one is taggable and
 *                             missing. The work queue.
 *   - 'likely-untaggable'   → no resource in the same category has ever been
 *                             tagged in the dataset. Either AWS doesn't allow
 *                             it or the org never has. Hidden by default.
 */
export type MissingTagBucket = 'actionable' | 'likely-untaggable';

export interface MissingTagRow {
  readonly accountId: string;
  readonly accountName: string;
  readonly resourceId: string;
  readonly service: string;
  readonly serviceCategory: string;
  readonly cost: Dollars;
  readonly closestOwner: EntityRef | null;
  readonly bucket: MissingTagBucket;
  /** Fraction of this resource's category (service, service_category) that IS
   *  tagged, by cost. 0 for likely-untaggable, >0 for actionable. */
  readonly categoryTaggedRatio: number;
}

/** A single service/category slice of cost that is not attributable to a
 *  resource — tax, commitment purchases, credits, and usage lines with
 *  no resource_id (e.g. inter-AZ data transfer). Reconciles the missing-tag
 *  totals against the overall cost. */
export interface NonResourceCostRow {
  readonly service: string;
  readonly serviceCategory: string;
  readonly chargeCategory: string;
  readonly cost: Dollars;
}

export interface MissingTagsResult {
  readonly rows: readonly MissingTagRow[];
  /** Total untagged resources found (rows may be capped for performance). */
  readonly totalRows: number;
  /** Cost of actionable untagged resources — the total to chase. */
  readonly totalActionableCost: Dollars;
  /** Cost of resources in categories where nothing is ever tagged. */
  readonly totalLikelyUntaggableCost: Dollars;
  /** Cost of line items that are not resource-bound (tax, support, etc.). */
  readonly totalNonResourceCost: Dollars;
  readonly actionableCount: number;
  readonly likelyUntaggableCount: number;
  /** Unfiltered totals (before minCost) for "X out of Y" display. */
  readonly unfilteredActionableCount: number;
  readonly unfilteredActionableCost: Dollars;
  readonly unfilteredLikelyUntaggableCount: number;
  readonly unfilteredLikelyUntaggableCost: Dollars;
  readonly nonResourceRows: readonly NonResourceCostRow[];
}

export interface EntityDetailParams {
  readonly entity: EntityRef;
  readonly dimension: DimensionId;
  readonly dateRange: DateRange;
  readonly filters: FilterMap;
  readonly granularity?: Granularity | undefined;
  readonly origin?: string | undefined;
}

export interface DailyCost {
  readonly date: DateString;
  readonly cost: Dollars;
  readonly breakdown: Readonly<Record<string, Dollars>>;
  readonly breakdownByAccount: Readonly<Record<string, Dollars>>;
}

export interface DistributionSlice {
  readonly name: string;
  readonly cost: Dollars;
  readonly percentage: number;
}

export interface EntityDetailResult {
  readonly entity: EntityRef;
  readonly totalCost: Dollars;
  readonly previousCost: Dollars;
  readonly percentChange: number;
  readonly dailyCosts: readonly DailyCost[];
  readonly byAccount: readonly DistributionSlice[];
  readonly byService: readonly DistributionSlice[];
  readonly bySubEntity: readonly DistributionSlice[];
}

export interface DailyCostsParams {
  readonly dateRange: DateRange;
  readonly filters: FilterMap;
  readonly groupBy: DimensionId;
  readonly granularity?: Granularity | undefined;
  readonly origin?: string | undefined;
}

export interface DailyCostDay {
  readonly date: DateString;
  readonly total: Dollars;
  readonly breakdown: Readonly<Record<string, Dollars>>;
}

export interface DailyCostsResult {
  readonly days: readonly DailyCostDay[];
  readonly groups: readonly string[];
  readonly totalCost: Dollars;
}

/** One row of the baseline-discovery query: a single day's cost for one tuple
 *  over the discovery grain (a set of built-in dimension columns). `tuple` maps
 *  each grain column to its raw value for this row. */
export interface BaselineDiscoveryRow {
  readonly date: DateString;
  readonly tuple: Readonly<Record<string, string>>;
  readonly cost: Dollars;
}

export type ImplementationEffort = 'VeryLow' | 'Low' | 'Medium' | 'High';

/** A Savings Plan or reservation term, spelled as Cost Optimization Hub does. */
export type CommitmentTerm = 'OneYear' | 'ThreeYears';
export type CommitmentPaymentOption = 'NoUpfront' | 'PartialUpfront' | 'AllUpfront';

/** The usage a commitment pool covers, matched against resource actions to
 *  find the ones that shrink it. A null field matches any value. */
export interface CommitmentUsageScope {
  /** The provider (one Cost Optimization Hub export) the pool belongs to. */
  readonly providerName: string;
  /** COH resource types whose spend the commitment would cover. */
  readonly resourceTypes: readonly string[];
  /** Null for a payer-level commitment, which covers every account. */
  readonly accountId: string | null;
  readonly region: string | null;
  /** Instance family a reservation or EC2 Instance Savings Plan is bound to
   *  (`t2`, `db.t3`); null for a Compute Savings Plan. */
  readonly family: string | null;
  /** RDS deployment option (`Single-AZ`, `Multi-AZ`). */
  readonly deployment: string | null;
}

/** The purchase a Savings Plan or reservation recommendation proposes. COH lists
 *  one recommendation per term, payment option and offering class of the same
 *  purchase, and one per kind of commitment that would cover the same usage. */
export interface CommitmentDetails {
  readonly term: CommitmentTerm | null;
  readonly paymentOption: CommitmentPaymentOption | null;
  /** EC2 Reserved Instances: `Standard` or `Convertible`; '' otherwise. */
  readonly offeringClass: string;
  readonly upfrontCost: Dollars | null;
  /** The monthly spend COH sized the commitment on. */
  readonly eligibleMonthlyCost: Dollars;
  /** Recommendations sharing a pool buy the same coverage on different terms. */
  readonly pool: string;
  /** Pools that also cover this pool's usage, broadest first: a Compute
   *  Savings Plan covers every EC2 Instance Savings Plan and EC2 RI pool. */
  readonly coveredBy: readonly string[];
  /** The pool, for people: `EC2 Reserved Instances · t2 · eu-west-1`. */
  readonly poolLabel: string;
  readonly scope: CommitmentUsageScope;
}

/** What a resource action changes, for the commitments it overlaps. */
export interface ResourceUsage {
  /** Instance family the resource runs on now (`t2`, `db.t3`), when known. */
  readonly family: string | null;
  /** Instance family the action moves it to, when known. */
  readonly targetFamily: string | null;
  /** RDS deployment option (`Single-AZ`, `Multi-AZ`), when known. */
  readonly deployment: string | null;
}

export interface SavingsRecommendation {
  readonly recommendationId: string;
  /** The provider whose Cost Optimization Hub export listed it. */
  readonly providerName: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly actionType: string;
  readonly resourceType: string;
  readonly summary: string;
  readonly region: string;
  readonly monthlySavings: Dollars;
  readonly monthlyCost: Dollars;
  readonly savingsPercentage: number;
  readonly effort: ImplementationEffort;
  readonly resourceArn: string;
  readonly currentDetails: string;
  readonly recommendedDetails: string;
  readonly currentSummary: string;
  readonly restartNeeded: boolean;
  readonly rollbackPossible: boolean;
  readonly recommendationSource: string;
  /** Set on Savings Plan and reservation purchases, null on resource actions. */
  readonly commitment: CommitmentDetails | null;
  /** Set on resource actions, null on commitment purchases. */
  readonly usage: ResourceUsage | null;
}

/** The Cost Optimization Hub export day a provider's recommendations come from. */
export interface SavingsSnapshot {
  readonly providerName: string;
  /** The export's `date=` partition: `YYYY-MM-DD` (`YYYY-MM` for old syncs). */
  readonly date: string;
}

/** A provider's latest snapshot that is on disk but could not be read. */
export interface UnreadSavingsSnapshot extends SavingsSnapshot {
  readonly error: string;
}

export interface SavingsResult {
  /** Every recommendation of each provider's latest snapshot, alternatives included. */
  readonly recommendations: readonly SavingsRecommendation[];
  /** `countSavings` over every recommendation, at the highest-savings option of
   *  each commitment pool. The Savings view recounts with the user's settings. */
  readonly totalMonthlySavings: Dollars;
  readonly snapshots: readonly SavingsSnapshot[];
  /** Latest snapshots that could not be read: their providers' recommendations
   *  are missing from `recommendations`, which is not the same as having none. */
  readonly unreadSnapshots: readonly UnreadSavingsSnapshot[];
  /** The currency of every amount above. Cost Optimization Hub names its
   *  own (`currency_code`), which need not be the workspace's billing
   *  currency: a workspace can hold AWS recommendations beside GCP files
   *  billed in another one. */
  readonly currency: WorkspaceCurrency;
}

export type SyncPhase = 'downloading' | 'repartitioning';

export type SyncStatus =
  | { readonly status: 'idle'; readonly lastSync: Date | null }
  | { readonly status: 'syncing'; readonly phase: SyncPhase; readonly progress: number; readonly filesTotal: number; readonly filesDone: number; readonly bytesTotal: number; readonly bytesDone: number; readonly message: string }
  | { readonly status: 'completed'; readonly lastSync: Date; readonly filesDownloaded: number }
  | { readonly status: 'failed'; readonly error: Error; readonly lastSync: Date | null };

export type SyncLogLevel = 'debug' | 'info' | 'warn' | 'error';

/** One line in the live, ephemeral sync/S3 activity log surfaced on the
 *  Data & Sync screen. `seq` is a monotonic id assigned by the main-process
 *  ring buffer — it gives the renderer stable React keys and lets it dedup the
 *  initial backlog against pushed lines. `ts` is epoch ms. */
export interface SyncLogLine {
  readonly seq: number;
  readonly ts: number;
  readonly level: SyncLogLevel;
  readonly message: string;
}

export type QueryState<T> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'success'; readonly data: T }
  | { readonly status: 'error'; readonly error: Error };
