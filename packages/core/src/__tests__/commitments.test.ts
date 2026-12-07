import { describe, it, expect } from 'vitest';
import { commitmentMetrics, EMPTY_COMMITMENT_TOTALS } from '../commitments/metrics.js';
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
      { bucket: '2026-01-05', kind: 'spot', commitment_type: '', effective_cost: 4, contracted_cost: 6 },
      { bucket: '2026-01-05', kind: 'used', commitment_type: 'Reservation', effective_cost: null, contracted_cost: Number.NaN },
    ]);
    expect(t).toEqual(EMPTY_COMMITMENT_TOTALS);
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
        { entity: 'Other', usedCost: 64, coveredOnDemandCost: 128, uncoveredOnDemandCost: 0 },
        { entity: 'Shared', usedCost: 9, coveredOnDemandCost: 18, uncoveredOnDemandCost: 36 },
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

  it('answers an empty list and result for no rows', () => {
    expect(buildCommitmentList([], new Map())).toEqual({ commitments: [], commitmentCount: 0 });
    const range = { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') };
    expect(emptyCommitmentsResult(range)).toEqual({
      dateRange: range, totals: EMPTY_COMMITMENT_TOTALS, byType: [], series: [], commitments: [], commitmentCount: 0,
    });
  });
});
