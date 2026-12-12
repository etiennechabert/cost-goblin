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

/** One bucket of the commitments series. */
export interface CommitmentSeriesPoint extends CommitmentTotals {
  /** The bucket's first day (the day, the week's Monday, the month's first),
   *  or for a series by the hour the hour, as `YYYY-MM-DD HH:00`. */
  readonly date: DateString;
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
  /** Debug-only: tags the query in the query log. */
  readonly origin?: string | undefined;
}

export interface CommitmentsResult {
  /** The range actually read: the requested one capped at the freshness lag. */
  readonly dateRange: DateRange;
  readonly totals: CommitmentTotals;
  /** Largest commitment cost first. */
  readonly byType: readonly CommitmentTypeTotals[];
  /** Oldest bucket first; a bucket with no commitment-related usage is absent. */
  readonly series: readonly CommitmentSeriesPoint[];
  /** Most unused cost first, then most cost. At most `COMMITMENT_ROW_LIMIT`. */
  readonly commitments: readonly CommitmentRow[];
  /** How many commitments had usage or unused cost in the range;
   *  `commitments` holds them all when it is no longer than the limit. */
  readonly commitmentCount: number;
}

/** The most commitments one result lists. A large organization holds
 *  thousands of reservations; the ones worth reading are the ones left unused,
 *  which the order puts first. */
export const COMMITMENT_ROW_LIMIT = 1000;

export interface CommitmentCoverageParams {
  readonly dateRange: DateRange;
  /** The dimension the usage is split by: any enabled built-in or tag. */
  readonly groupBy: DimensionId;
  /** Keeps the usage these filters match (`CommitmentUsageParams.filters`). */
  readonly filters?: FilterMap | undefined;
  readonly origin?: string | undefined;
}

/** Commitment coverage of one entity's usage. Unused commitment is no one's
 *  usage, so it has no row here. */
export interface CommitmentCoverageRow {
  readonly entity: EntityRef;
  readonly usedCost: Dollars;
  readonly coveredOnDemandCost: Dollars;
  readonly uncoveredOnDemandCost: Dollars;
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

/** The sums of `CommitmentTotals` that are of usage. Unused commitment is no
 *  usage: it has no service, account or tag but its commitment's own. */
export type CommitmentUsageTotals = Omit<CommitmentTotals, 'unusedCost'>;

/** One bucket of the eligible usage series: `CommitmentSeriesPoint` without
 *  the unused commitment. */
export interface CommitmentUsagePoint extends CommitmentUsageTotals {
  /** As `CommitmentSeriesPoint.date`. */
  readonly date: DateString;
  /** `coveredOnDemandCost` split by commitment type. */
  readonly coveredByType: Readonly<Record<string, Dollars>>;
}

export interface CommitmentUsageParams {
  readonly dateRange: DateRange;
  /** The series' bucket, as `CommitmentsParams.granularity`. */
  readonly granularity?: Granularity | undefined;
  /** Keeps the usage these filters match: a row counts when it matches every
   *  dimension listed. Which kinds of on-demand usage are eligible is still
   *  read from every commitment of the range, filtered out or not, so a
   *  filter never changes what an entity's coverage is. None is no filter. */
  readonly filters: FilterMap;
  readonly origin?: string | undefined;
}

/** The eligible usage of the range, covered and on demand, that the filters
 *  keep. With no filter its figures are those of `CommitmentsResult`. */
export interface CommitmentUsageResult {
  /** The range actually read: the requested one capped at the freshness lag. */
  readonly dateRange: DateRange;
  readonly totals: CommitmentUsageTotals;
  /** Oldest bucket first; a bucket with no eligible usage is absent. */
  readonly series: readonly CommitmentUsagePoint[];
}
