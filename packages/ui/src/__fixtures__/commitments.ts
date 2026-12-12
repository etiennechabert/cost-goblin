import { asDateString, asDollars, asEntityRef } from '@costgoblin/core/browser';
import type { CommitmentCoverageResult, CommitmentRow, CommitmentUsageResult, CommitmentsResult, DateRange, FilterMap, Granularity } from '@costgoblin/core/browser';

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

/** `granularity` only changes how the two series points are keyed: by the
 *  hour (`YYYY-MM-DD HH:00`) for an hourly series, by the day for any other. */
export function mockCommitmentsResult(dateRange: DateRange, granularity?: Granularity): CommitmentsResult {
  const [first, second] = granularity === 'hourly' ? ['2026-03-01 00:00', '2026-03-01 01:00'] : ['2026-03-01', '2026-03-02'];
  return {
    dateRange,
    totals: { usedCost: asDollars(9000), unusedCost: asDollars(1000), coveredOnDemandCost: asDollars(14800), uncoveredOnDemandCost: asDollars(5200) },
    byType: [
      { type: 'Savings Plan', usedCost: asDollars(5000), unusedCost: asDollars(1000), coveredOnDemandCost: asDollars(9000), uncoveredOnDemandCost: asDollars(0) },
      { type: 'Reservation', usedCost: asDollars(4000), unusedCost: asDollars(0), coveredOnDemandCost: asDollars(5800), uncoveredOnDemandCost: asDollars(0) },
    ],
    series: [
      {
        date: asDateString(first),
        usedCost: asDollars(4500), unusedCost: asDollars(300), coveredOnDemandCost: asDollars(7400), uncoveredOnDemandCost: asDollars(2600),
        coveredByType: { 'Savings Plan': asDollars(4500), Reservation: asDollars(2900) },
      },
      {
        date: asDateString(second),
        usedCost: asDollars(4500), unusedCost: asDollars(700), coveredOnDemandCost: asDollars(7400), uncoveredOnDemandCost: asDollars(2600),
        coveredByType: { 'Savings Plan': asDollars(4500), Reservation: asDollars(2900) },
      },
    ],
    commitments: [MOCK_SAVINGS_PLAN, MOCK_RESERVATION],
    commitmentCount: 2,
  };
}

/** A filter on the dimension the split is by keeps the entities it lists;
 *  one on another dimension keeps them all. */
export function mockCommitmentCoverageResult(dateRange: DateRange, groupBy: string, filters: FilterMap = {}): CommitmentCoverageResult {
  // One set of numbers under entity names that say which split was asked for.
  const names = groupBy === 'service'
    ? ['Amazon Elastic Compute Cloud', 'Amazon Relational Database Service', '']
    : [`${groupBy}-a`, `${groupBy}-b`, ''];
  const sums: readonly (readonly [used: number, covered: number, uncovered: number])[] = [[5000, 9000, 3000], [4000, 5800, 2000], [0, 0, 200]];
  const kept = Object.entries(filters).find(([id, values]) => id === groupBy && values !== undefined && values.length > 0)?.[1];
  const rows = names
    .map((name, i) => {
      const [used, covered, uncovered] = sums[i] ?? [0, 0, 0];
      return { entity: asEntityRef(name), usedCost: asDollars(used), coveredOnDemandCost: asDollars(covered), uncoveredOnDemandCost: asDollars(uncovered) };
    })
    .filter(row => kept === undefined || kept.some(value => String(value) === String(row.entity)));
  return { dateRange, entityCount: rows.length, rows };
}

/** The usage a filter keeps: the reservation's part of each bucket of
 *  `mockCommitmentsResult`, whatever the filter. With none, all of it. */
export function mockCommitmentUsageResult(dateRange: DateRange, granularity: Granularity | undefined, filters: FilterMap): CommitmentUsageResult {
  const whole = mockCommitmentsResult(dateRange, granularity);
  const filtered = Object.values(filters).some(values => values !== undefined && values.length > 0);
  const series = whole.series.map(p => (filtered
    ? { date: p.date, usedCost: asDollars(2000), coveredOnDemandCost: asDollars(2900), uncoveredOnDemandCost: asDollars(1000), coveredByType: { Reservation: asDollars(2900) } }
    : { date: p.date, usedCost: p.usedCost, coveredOnDemandCost: p.coveredOnDemandCost, uncoveredOnDemandCost: p.uncoveredOnDemandCost, coveredByType: p.coveredByType }));
  return {
    dateRange,
    totals: {
      usedCost: asDollars(series.reduce((sum, p) => sum + p.usedCost, 0)),
      coveredOnDemandCost: asDollars(series.reduce((sum, p) => sum + p.coveredOnDemandCost, 0)),
      uncoveredOnDemandCost: asDollars(series.reduce((sum, p) => sum + p.uncoveredOnDemandCost, 0)),
    },
    series,
  };
}
