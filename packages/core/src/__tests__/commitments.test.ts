import { describe, it, expect } from 'vitest';
import { commitmentMetrics, EMPTY_COMMITMENT_TOTALS } from '../commitments/metrics.js';
import { commitmentOffer } from '../commitments/offer.js';
import { buildCommitmentCoverage, buildCommitmentList, buildCommitmentSeries, emptyCommitmentsResult, UNTYPED_COMMITMENT } from '../commitments/result.js';
import { asDateString, asDollars } from '../types/branded.js';
import type { CommitmentTotals } from '../types/commitments.js';

function totals(used: number, unused: number, covered: number, uncovered: number): CommitmentTotals {
  return { usedCost: asDollars(used), unusedCost: asDollars(unused), coveredOnDemandCost: asDollars(covered), uncoveredOnDemandCost: asDollars(uncovered) };
}

describe('commitmentMetrics', () => {
  it('has no rate where there is nothing to divide by', () => {
    expect(commitmentMetrics(EMPTY_COMMITMENT_TOTALS)).toEqual({
      commitmentCost: 0, eligibleOnDemandCost: 0, netSavings: 0, utilization: null, coverage: null, effectiveSavingsRate: null,
    });
  });

  it('reports no coverage, not an unknown one, when eligible usage ran all on demand', () => {
    const m = commitmentMetrics(totals(0, 0, 0, 80));
    expect(m.coverage).toBe(0);
    expect(m.utilization).toBeNull();
    expect(m.effectiveSavingsRate).toBe(0);
  });

  it('goes negative when the commitments cost more than the usage they covered was worth', () => {
    // 40 of a 100 commitment used, on usage worth 60 on demand.
    const m = commitmentMetrics(totals(40, 60, 60, 0));
    expect(m.netSavings).toBe(-40);
    expect(m.utilization).toBe(0.4);
    expect(m.effectiveSavingsRate).toBeCloseTo(-40 / 60, 10);
  });
});

describe('commitment results', () => {
  it('files a commitment with no type under a label of its own', () => {
    const { byType, series } = buildCommitmentSeries([
      { bucket: '2026-01-05', kind: 'used', commitment_type: '', effective_cost: 4, contracted_cost: 6 },
    ]);
    expect(byType.map(t => t.type)).toEqual([UNTYPED_COMMITMENT]);
    expect(series[0]?.coveredByType).toEqual({ [UNTYPED_COMMITMENT]: 6 });
  });

  it('ignores a kind it does not know and a cost that is no number', () => {
    const { totals: t } = buildCommitmentSeries([
      { bucket: '2026-01-05', kind: 'credit', commitment_type: '', effective_cost: 4, contracted_cost: 6 },
      { bucket: '2026-01-05', kind: 'used', commitment_type: 'Reservation', effective_cost: null, contracted_cost: Number.NaN },
    ]);
    expect(t).toEqual(EMPTY_COMMITMENT_TOTALS);
  });

  // The query orders by spot cost what has no eligible usage, and cuts at its
  // cap in that order: the rows keep it.
  it('lists entities with spot usage alone by what it cost, ahead of one with no usage', () => {
    const coverage = buildCommitmentCoverage([
      { entity: 'compute', used_cost: 4, covered_cost: 8, uncovered_cost: 0, spot_cost: 0, entity_count: 4 },
      { entity: 'zeta', used_cost: 0, covered_cost: 0, uncovered_cost: 0, spot_cost: 7, entity_count: 4 },
      { entity: 'beta', used_cost: 0, covered_cost: 0, uncovered_cost: 0, spot_cost: 2, entity_count: 4 },
      { entity: 'a plan', used_cost: 0, covered_cost: 0, uncovered_cost: 0, spot_cost: 0, entity_count: 4 },
    ]);
    expect(coverage.rows.map(r => [r.entity, r.spotCost])).toEqual([['compute', 0], ['zeta', 7], ['beta', 2], ['a plan', 0]]);
  });

  it('sums coverage rows that come out under one name, and counts the rows left', () => {
    const coverage = buildCommitmentCoverage(
      [
        { entity: '111', used_cost: 1, covered_cost: 2, uncovered_cost: 4, entity_count: 3 },
        { entity: '222', used_cost: 8, covered_cost: 16, uncovered_cost: 32, entity_count: 3 },
        { entity: '333', used_cost: 64, covered_cost: 128, uncovered_cost: 0, entity_count: 3 },
      ],
      id => (id === '333' ? 'Other' : 'Shared'),
    );
    expect(coverage).toEqual({
      rows: [
        { entity: 'Other', usedCost: 64, coveredOnDemandCost: 128, uncoveredOnDemandCost: 0, spotCost: 0 },
        { entity: 'Shared', usedCost: 9, coveredOnDemandCost: 18, uncoveredOnDemandCost: 36, spotCost: 0 },
      ],
      entityCount: 2,
    });
  });

  it('counts the entities the query grouped when its cap cut some off', () => {
    const coverage = buildCommitmentCoverage([
      { entity: 'a', used_cost: 1, covered_cost: 2, uncovered_cost: 0, entity_count: 700 },
      { entity: 'b', used_cost: 1, covered_cost: 1, uncovered_cost: 0, entity_count: 700 },
    ]);
    expect(coverage.rows.map(r => r.entity)).toEqual(['a', 'b']);
    expect(coverage.entityCount).toBe(700);
    expect(buildCommitmentCoverage([])).toEqual({ rows: [], entityCount: 0 });
  });

  it('maps a row\'s price id and fee times, and reads their absence as null', () => {
    const { commitments } = buildCommitmentList([
      { commitment_id: 'ri-1', commitment_type: 'Reservation', sku_price_id: 'SKU.7NE97W5U4E.RATE', billed_from: '2026-09-05 08:30', ends_at: '2026-09-10 12:16' },
      { commitment_id: 'sp-1', commitment_type: 'Savings Plan', sku_price_id: '', billed_from: null, ends_at: null },
    ], new Map());
    expect(commitments.map(c => [c.offer, c.billedFrom, c.endsAt])).toEqual([
      [{ term: 'OneYear', paymentOption: 'NoUpfront', offeringClass: 'Convertible' }, '2026-09-05 08:30', '2026-09-10 12:16'],
      [null, null, null],
    ]);
  });

  it('answers an empty list and result for no rows', () => {
    expect(buildCommitmentList([], new Map())).toEqual({ commitments: [], commitmentCount: 0, endedUnused: { cost: 0, count: 0, ofCost: 0 } });
    const range = { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') };
    expect(emptyCommitmentsResult(range)).toEqual({
      dateRange: range, totals: EMPTY_COMMITMENT_TOTALS, spot: { cost: 0, onDemandCost: 0 }, byType: [], series: [], commitments: [], commitmentCount: 0, endedUnused: { cost: 0, count: 0, ofCost: 0 },
    });
  });
});

describe('commitmentOffer', () => {
  it('reads the offer term code in the middle of an AWS price id', () => {
    expect(commitmentOffer('2223B6PCG6QAUYY6.38NPMPTW36.6YS6EN2CT7', 'Reservation')).toEqual({ term: 'ThreeYears', paymentOption: 'PartialUpfront', offeringClass: 'Standard' });
    expect(commitmentOffer('2223B6PCG6QAUYY6.VJWZNREJX2.6YS6EN2CT7', 'Reservation')).toEqual({ term: 'OneYear', paymentOption: 'AllUpfront', offeringClass: 'Convertible' });
  });

  it('gives the offering class to reservations only', () => {
    expect(commitmentOffer('PLAN.4NA7Y494T4.RATE', 'Savings Plan')).toEqual({ term: 'OneYear', paymentOption: 'NoUpfront', offeringClass: '' });
  });

  it('reads no offer from an id that names none', () => {
    // On demand, a code of no known offer, a property every object has, and ids of another shape.
    for (const id of ['SKU.JRTCKXETXF.6YS6EN2CT7', 'SKU.YTVHEVGPBZ.RATE', 'SKU.constructor.RATE', '4NA7Y494T4', '', 'services/6F81-5844-456A/skus/ABCD']) {
      expect(commitmentOffer(id, 'Reservation')).toBeNull();
    }
  });
});
