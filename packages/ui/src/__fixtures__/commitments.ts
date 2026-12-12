import { asDateString, asDollars, asEntityRef } from '@costgoblin/core/browser';
import type { CommitmentCoverageResult, CommitmentRow, CommitmentsResult, DateRange, FilterMap, Granularity, SavingsPlanKind } from '@costgoblin/core/browser';

/** A savings plan with an unused part and a fully used reservation, over two
 *  days. The totals are round on purpose: 74.0% coverage, 90.0% utilization. */

export const MOCK_SAVINGS_PLAN: CommitmentRow = {
  provider: 'aws-main',
  id: 'arn:aws:savingsplans::111111111111:savingsplan/sp-compute-1',
  type: 'Savings Plan',
  description: '3 year No Upfront Compute Savings Plan',
  skuMeter: 'ComputeSP:3yrNoUpfront',
  service: 'Savings Plans for AWS Compute usage',
  region: 'global',
  accountId: '111111111111',
  accountName: 'Payer',
  usedCost: asDollars(5000),
  unusedCost: asDollars(1000),
  coveredOnDemandCost: asDollars(9000),
  offer: { term: 'ThreeYears', paymentOption: 'NoUpfront', offeringClass: '' },
  billedFrom: null,
  endsAt: null,
};

export const MOCK_RESERVATION: CommitmentRow = {
  provider: 'aws-main',
  id: 'arn:aws:rds:eu-west-1:222222222222:ri:ri-mysql-1',
  type: 'Reservation',
  description: 'USD 0.3138 hourly fee per MySQL, db.r6g.large instance',
  skuMeter: 'EU-HeavyUsage:db.r6g.large',
  service: 'Amazon Relational Database Service',
  region: 'eu-west-1',
  accountId: '222222222222',
  accountName: 'Production',
  usedCost: asDollars(4000),
  unusedCost: asDollars(0),
  coveredOnDemandCost: asDollars(5800),
  offer: { term: 'OneYear', paymentOption: 'NoUpfront', offeringClass: 'Standard' },
  billedFrom: null,
  endsAt: null,
};

/** A reservation bought on March 2 and exchanged on March 10, mostly unused. */
export const MOCK_ENDED_RESERVATION: CommitmentRow = {
  ...MOCK_RESERVATION,
  id: 'arn:aws:ec2:eu-west-1:222222222222:reserved-instances/ri-old-1',
  description: 'USD 0.04 hourly fee per Linux/UNIX (Amazon VPC), m5.large instance',
  skuMeter: 'EU-HeavyUsage:m5.large',
  service: 'Amazon Elastic Compute Cloud',
  usedCost: asDollars(100),
  unusedCost: asDollars(700),
  coveredOnDemandCost: asDollars(150),
  offer: { term: 'ThreeYears', paymentOption: 'NoUpfront', offeringClass: 'Convertible' },
  billedFrom: '2026-03-02 08:30',
  endsAt: '2026-03-10 12:16',
};

const MOCK_DAY_SPOT = { cost: asDollars(600), onDemandCost: asDollars(1500) };

function hasValues(filters: FilterMap | undefined): boolean {
  return Object.values(filters ?? {}).some(values => values !== undefined && values.length > 0);
}

/** What any filter keeps of `mockCommitmentsResult`: the reservation, its
 *  usage, a tenth of the unused cost and a third of the spot usage. 74.4%
 *  coverage, 95.2% utilization. */
function mockFilteredCommitmentsResult(dateRange: DateRange, dates: readonly [string, string]): CommitmentsResult {
  const point = { usedCost: asDollars(2000), unusedCost: asDollars(100), coveredOnDemandCost: asDollars(2900), uncoveredOnDemandCost: asDollars(1000) };
  return {
    dateRange,
    totals: { usedCost: asDollars(4000), unusedCost: asDollars(200), coveredOnDemandCost: asDollars(5800), uncoveredOnDemandCost: asDollars(2000) },
    byType: [{ type: 'Reservation', usedCost: asDollars(4000), unusedCost: asDollars(200), coveredOnDemandCost: asDollars(5800), uncoveredOnDemandCost: asDollars(0) }],
    spot: { cost: asDollars(400), onDemandCost: asDollars(1000) },
    series: dates.map(date => ({ date: asDateString(date), ...point, spot: { cost: asDollars(200), onDemandCost: asDollars(500) }, coveredByType: { Reservation: asDollars(2900) } })),
    commitments: [MOCK_RESERVATION],
    commitmentCount: 1,
    endedUnused: { cost: asDollars(0), count: 0, ofCost: asDollars(0) },
  };
}

/** `granularity` only changes how the two series points are keyed: by the
 *  hour (`YYYY-MM-DD HH:00`) for an hourly series, by the day for any other.
 *  Any filter with a value answers the same narrower figures. */
export function mockCommitmentsResult(dateRange: DateRange, granularity?: Granularity, filters?: FilterMap): CommitmentsResult {
  const dates: readonly [string, string] = granularity === 'hourly' ? ['2026-03-01 00:00', '2026-03-01 01:00'] : ['2026-03-01', '2026-03-02'];
  if (hasValues(filters)) return mockFilteredCommitmentsResult(dateRange, dates);
  const [first, second] = dates;
  return {
    dateRange,
    totals: { usedCost: asDollars(9000), unusedCost: asDollars(1000), coveredOnDemandCost: asDollars(14800), uncoveredOnDemandCost: asDollars(5200) },
    byType: [
      { type: 'Savings Plan', usedCost: asDollars(5000), unusedCost: asDollars(1000), coveredOnDemandCost: asDollars(9000), uncoveredOnDemandCost: asDollars(0) },
      { type: 'Reservation', usedCost: asDollars(4000), unusedCost: asDollars(0), coveredOnDemandCost: asDollars(5800), uncoveredOnDemandCost: asDollars(0) },
    ],
    // Spot usage at 40% of its on-demand price, half of it each day.
    spot: { cost: asDollars(1200), onDemandCost: asDollars(3000) },
    series: [
      {
        date: asDateString(first),
        usedCost: asDollars(4500), unusedCost: asDollars(300), coveredOnDemandCost: asDollars(7400), uncoveredOnDemandCost: asDollars(2600),
        spot: MOCK_DAY_SPOT,
        coveredByType: { 'Savings Plan': asDollars(4500), Reservation: asDollars(2900) },
      },
      {
        date: asDateString(second),
        usedCost: asDollars(4500), unusedCost: asDollars(700), coveredOnDemandCost: asDollars(7400), uncoveredOnDemandCost: asDollars(2600),
        spot: MOCK_DAY_SPOT,
        coveredByType: { 'Savings Plan': asDollars(4500), Reservation: asDollars(2900) },
      },
    ],
    commitments: [MOCK_SAVINGS_PLAN, MOCK_RESERVATION],
    commitmentCount: 2,
    endedUnused: { cost: asDollars(0), count: 0, ofCost: asDollars(0) },
  };
}

const MOCK_PLAN_SERVICES: Readonly<Record<SavingsPlanKind, readonly string[]>> = {
  compute: ['Amazon Elastic Compute Cloud'],
  database: ['Amazon Relational Database Service'],
  sagemaker: [],
};

/** A filter on the dimension the split is by keeps the entities it lists;
 *  one on another dimension keeps them all. A plan keeps the services it
 *  covers: one each for Compute and Database, none for SageMaker. */
export function mockCommitmentCoverageResult(dateRange: DateRange, groupBy: string, filters: FilterMap = {}, plan?: SavingsPlanKind): CommitmentCoverageResult {
  // One set of numbers under entity names that say which split was asked for.
  const names = groupBy === 'service'
    ? ['Amazon Elastic Compute Cloud', 'Amazon Relational Database Service', '']
    : [`${groupBy}-a`, `${groupBy}-b`, ''];
  // The first entity has all the spot usage.
  const sums: readonly (readonly [used: number, covered: number, uncovered: number, spot: number])[] = [[5000, 9000, 3000, 1200], [4000, 5800, 2000, 0], [0, 0, 200, 0]];
  const kept = Object.entries(filters).find(([id, values]) => id === groupBy && values !== undefined && values.length > 0)?.[1];
  const rows = names
    .map((name, i) => {
      const [used, covered, uncovered, spot] = sums[i] ?? [0, 0, 0, 0];
      return { entity: asEntityRef(name), usedCost: asDollars(used), coveredOnDemandCost: asDollars(covered), uncoveredOnDemandCost: asDollars(uncovered), spotCost: asDollars(spot) };
    })
    .filter(row => kept === undefined || kept.some(value => String(value) === String(row.entity)))
    .filter(row => plan === undefined || MOCK_PLAN_SERVICES[plan].includes(row.entity));
  return { dateRange, entityCount: rows.length, rows };
}
