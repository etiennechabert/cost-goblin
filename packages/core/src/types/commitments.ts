import type { DateString, DimensionId, Dollars, EntityRef } from './branded.js';
import type { CommitmentPaymentOption, CommitmentTerm, DateRange, FilterMap, Granularity } from './query.js';

/** The four sums every figure on the Commitments page derives from
 *  (`commitmentMetrics`). All are read off `ChargeCategory = 'Usage'` rows:
 *
 *  - `usedCost`: EffectiveCost of the usage a commitment covered
 *    (`CommitmentDiscountStatus = 'Used'`): the amortized commitment fee that
 *    paid for something.
 *  - `unusedCost`: EffectiveCost of the `'Unused'` rows: the fee nothing used.
 *  - `coveredOnDemandCost`: ContractedCost of the covered usage: what it would
 *    have cost on demand, at the account's negotiated rates.
 *  - `uncoveredOnDemandCost`: ContractedCost of the on-demand
 *    (`PricingCategory = 'Standard'`) usage a commitment could have covered:
 *    usage of the same provider, service, operation and pricing unit as usage
 *    one did cover in the range. FOCUS has no "eligible" flag, so this is read
 *    from what the commitments actually applied to. */
export interface CommitmentTotals {
  readonly usedCost: Dollars;
  readonly unusedCost: Dollars;
  readonly coveredOnDemandCost: Dollars;
  readonly uncoveredOnDemandCost: Dollars;
}

/** `CommitmentTotals` of one commitment type (FOCUS `CommitmentDiscountType`,
 *  as the provider writes it: AWS's `Savings Plan`, `Reservation`). On-demand
 *  usage belongs to no type, so `uncoveredOnDemandCost` is always 0 here. */
export interface CommitmentTypeTotals extends CommitmentTotals {
  readonly type: string;
}

/** Spot usage: what it cost, and what the same usage costs on demand. A
 *  commitment cannot cover it and it is no gap in coverage, so it is in none
 *  of the four sums of `CommitmentTotals`. */
export interface SpotUsage {
  /** What the spot usage was billed, amortized (EffectiveCost). */
  readonly cost: Dollars;
  /** The same usage at the provider's on-demand list price (ListCost). A
   *  line never counts nearer zero than it cost: a provider that lists no
   *  price for a spot line counts it at what it cost, and a line a correction
   *  took below zero takes back the list price of the line it corrects. */
  readonly onDemandCost: Dollars;
}

/** One bucket of the commitments series. */
export interface CommitmentSeriesPoint extends CommitmentTotals {
  /** The bucket's first day (the day, the week's Monday, the month's first),
   *  or for a series by the hour the hour, as `YYYY-MM-DD HH:00`. */
  readonly date: DateString;
  /** The bucket's spot usage. */
  readonly spot: SpotUsage;
  /** `coveredOnDemandCost` split by commitment type. */
  readonly coveredByType: Readonly<Record<string, Dollars>>;
}

/** What a commitment was bought as, as its provider's price says it. */
export interface CommitmentOffer {
  readonly term: CommitmentTerm;
  readonly paymentOption: CommitmentPaymentOption;
  /** An AWS reservation's offering class, `Standard` or `Convertible` (only a
   *  convertible one can be exchanged); '' for a commitment that has none. */
  readonly offeringClass: string;
}

/** One commitment (a reservation, a savings plan) over the range. */
export interface CommitmentRow {
  /** Which configured provider's export it came from. */
  readonly provider: string;
  /** FOCUS `CommitmentDiscountId`: on AWS the reservation's or plan's ARN. */
  readonly id: string;
  readonly type: string;
  /** What the provider calls it on its purchase line ("3 year No Upfront
   *  Compute Savings Plan"), '' when no purchase line was read. */
  readonly description: string;
  /** The meter of its purchase or unused line (`EU-HeavyUsage:c7gd.medium`,
   *  `ComputeSP:3yrNoUpfront`), '' when it has neither. */
  readonly skuMeter: string;
  readonly service: string;
  readonly region: string;
  /** The account that holds it; '' when only covered usage was read. */
  readonly accountId: string;
  readonly accountName: string;
  readonly usedCost: Dollars;
  readonly unusedCost: Dollars;
  readonly coveredOnDemandCost: Dollars;
  /** Its term and how it is paid, when its fee or unused line carries a price
   *  the app can read them from (`commitmentOffer`); null otherwise. */
  readonly offer: CommitmentOffer | null;
  /** The minute its recurring fee starts at, as `YYYY-MM-DD HH:MM` (UTC), when
   *  that is inside the billing periods read; null for a commitment already
   *  billed when they start. It is when the export first bills the commitment:
   *  its purchase, unless it was moved into the billing account later. */
  readonly billedFrom: string | null;
  /** The last minute its recurring fee is billed for, as `YYYY-MM-DD HH:MM`
   *  (UTC), when the periods read show that fee stopping while another
   *  commitment of the provider is billed on: it expired, or was exchanged or
   *  sold. Null while it is billed like the others. A provider's export has
   *  no end date ahead of time: this says a commitment has ended, not when one
   *  still running will. */
  readonly endsAt: string | null;
}

export interface CommitmentsParams {
  readonly dateRange: DateRange;
  /** The series' bucket: daily (default), weekly, monthly or hourly. An
   *  hourly series is read from the hourly files, over the same whole days. */
  readonly granularity?: Granularity | undefined;
  /** Narrows every figure to the usage these filters match: a row counts when
   *  it matches every dimension listed. Used cost, covered usage and on-demand
   *  usage are kept by the row. A commitment's unused cost is no row of usage,
   *  so it counts by the share of the commitment's use in the range that the
   *  filters keep (one that paid for nothing: all of it when its own unused
   *  line matches, none otherwise): the shares of filters that split the
   *  usage add up to the whole, and a commitment keeps its utilization under
   *  any of them. `commitments` lists those with such a share, each with its
   *  whole figures. Which kinds of on-demand usage are eligible is still read
   *  from every commitment of the range. None is no filter. */
  readonly filters?: FilterMap | undefined;
  /** Debug-only: tags the query in the query log. */
  readonly origin?: string | undefined;
}

export interface CommitmentsResult {
  /** The range actually read: the requested one capped at the freshness lag. */
  readonly dateRange: DateRange;
  readonly totals: CommitmentTotals;
  /** Largest commitment cost first. */
  readonly byType: readonly CommitmentTypeTotals[];
  /** The range's spot usage, of the usage the filters keep. */
  readonly spot: SpotUsage;
  /** Oldest bucket first; a bucket with no commitment-related usage and no
   *  spot usage is absent. */
  readonly series: readonly CommitmentSeriesPoint[];
  /** Most unused cost first, then most cost. At most `COMMITMENT_ROW_LIMIT`. */
  readonly commitments: readonly CommitmentRow[];
  /** How many commitments had usage or unused cost in the range;
   *  `commitments` holds them all when it is no longer than the limit. */
  readonly commitmentCount: number;
  /** The part of the unused cost that sits on commitments whose fee ended on
   *  or before the range's last day, and how many of them have such a part
   *  (`UNUSED_COST_FLOOR` or more). Over every commitment, not only those
   *  listed, and by the share the filters keep, as `totals.unusedCost` is.
   *  Read from the daily files, as the list is. By the hour the totals come
   *  from the hourly files, which can hold fewer days: `ofCost` is the unused
   *  cost of every commitment over the same daily files, for a reader to tell
   *  whether `cost` is a part of the total it has. */
  readonly endedUnused: { readonly cost: Dollars; readonly count: number; readonly ofCost: Dollars };
}

/** The least unused cost worth calling unused: half a cent, the least that
 *  shows as other than $0.00. Providers write lines far smaller than that. */
export const UNUSED_COST_FLOOR = 0.005;

/** The most commitments one result lists. A large organization holds
 *  thousands of reservations; the ones worth reading are the ones left unused,
 *  which the order puts first. */
export const COMMITMENT_ROW_LIMIT = 1000;

export interface CommitmentCoverageParams {
  readonly dateRange: DateRange;
  /** The dimension the usage is split by: any enabled built-in or tag. */
  readonly groupBy: DimensionId;
  /** Keeps the usage these filters match (`CommitmentsParams.filters`). */
  readonly filters?: FilterMap | undefined;
  /** Keeps the usage a savings plan of this kind covers
   *  (`SAVINGS_PLAN_KINDS`): split by the service, the rows are the services
   *  to filter the page to. */
  readonly plan?: SavingsPlanKind | undefined;
  readonly origin?: string | undefined;
}

/** Commitment coverage of one entity's usage. Unused commitment is no one's
 *  usage, so it has no row here. */
export interface CommitmentCoverageRow {
  readonly entity: EntityRef;
  readonly usedCost: Dollars;
  readonly coveredOnDemandCost: Dollars;
  readonly uncoveredOnDemandCost: Dollars;
  /** What the entity's spot usage cost. In no other figure of the row: an
   *  entity with spot usage alone has a row of zeros beside it. */
  readonly spotCost: Dollars;
}

export interface CommitmentCoverageResult {
  readonly dateRange: DateRange;
  /** Most commitment-eligible usage first. At most `COMMITMENT_COVERAGE_ROW_LIMIT`. */
  readonly rows: readonly CommitmentCoverageRow[];
  /** How many entities the split has: more than `rows` holds when it was cut
   *  at the limit, and the rows then add up to less than the totals. */
  readonly entityCount: number;
}

export const COMMITMENT_COVERAGE_ROW_LIMIT = 500;

/** The kinds of AWS savings plan the page has a quick filter for. */
export type SavingsPlanKind = 'compute' | 'database' | 'sagemaker';
