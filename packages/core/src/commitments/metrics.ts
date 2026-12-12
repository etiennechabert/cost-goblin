import type { CommitmentTotals, SpotUsage } from '../types/commitments.js';
import { asDollars } from '../types/branded.js';

/** The figures the Commitments page shows, derived from a `CommitmentTotals`.
 *  The three rates are fractions (0.74 = 74%), null when their denominator is
 *  0: no commitment to utilize, or no usage a commitment could cover. */
export interface CommitmentMetrics {
  /** Amortized cost of the commitments: used plus unused. */
  readonly commitmentCost: number;
  /** On-demand cost of all the usage a commitment covered or could have. */
  readonly eligibleOnDemandCost: number;
  /** What the commitments saved over paying on demand for the usage they
   *  covered, once the unused part is paid for. Negative when they cost more
   *  than the usage was worth. */
  readonly netSavings: number;
  /** Share of the commitment cost that paid for usage. */
  readonly utilization: number | null;
  /** Share of the eligible usage, at on-demand cost, a commitment covered. */
  readonly coverage: number | null;
  /** Net savings over the on-demand cost of the eligible usage: how far below
   *  on-demand rates that usage was bought, all commitments and the usage
   *  left on demand counted. */
  readonly effectiveSavingsRate: number | null;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

export function commitmentMetrics(totals: CommitmentTotals): CommitmentMetrics {
  const commitmentCost = totals.usedCost + totals.unusedCost;
  const eligibleOnDemandCost = totals.coveredOnDemandCost + totals.uncoveredOnDemandCost;
  const netSavings = totals.coveredOnDemandCost - commitmentCost;
  return {
    commitmentCost,
    eligibleOnDemandCost,
    netSavings,
    utilization: ratio(totals.usedCost, commitmentCost),
    coverage: ratio(totals.coveredOnDemandCost, eligibleOnDemandCost),
    effectiveSavingsRate: ratio(netSavings, eligibleOnDemandCost),
  };
}

/** No spot usage. */
export const NO_SPOT_USAGE: SpotUsage = { cost: asDollars(0), onDemandCost: asDollars(0) };

export const EMPTY_COMMITMENT_TOTALS: CommitmentTotals = {
  usedCost: asDollars(0),
  unusedCost: asDollars(0),
  coveredOnDemandCost: asDollars(0),
  uncoveredOnDemandCost: asDollars(0),
};
