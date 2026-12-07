// Budgets proposed from what a dimension's values cost in the months before.
// Pure, no Node imports: the Budgets page builds its suggestions with it.
import { MAX_BUDGET_NAME_LENGTH } from '../config/budgets-validator.js';
import type { DateString } from '../types/branded.js';
import { monthRange, shiftMonth } from './standing.js';

/** How many complete months a suggestion averages. */
export const SUGGESTION_MONTHS = 3;
/** The room a suggested budget leaves above the average month. */
export const SUGGESTION_HEADROOM = 0.1;
/** How many of a dimension's values are suggested, costliest first. */
export const SUGGESTIONS_PER_DIMENSION = 10;

/** One value of a dimension and what it cost in a month. */
export interface ValueMonthCost {
  readonly value: string;
  readonly label: string;
  readonly cost: number;
}

export interface BudgetSuggestion {
  /** The dimension's value the budget would filter on. */
  readonly value: string;
  readonly label: string;
  /** What the value cost in an average month of the months read. */
  readonly averageMonth: number;
  /** The proposed budget: the average month plus headroom, rounded up. */
  readonly monthlyAmount: number;
}

/** The `count` complete months before `cutoff` (the newest day with readable
 *  data), newest first, as YYYY-MM. The cutoff's own month counts only when
 *  the cutoff is its last day. Empty when `cutoff` is not a day. */
export function completeMonthsBefore(cutoff: DateString, count: number = SUGGESTION_MONTHS): string[] {
  const cutoffMonth = cutoff.slice(0, 7);
  const range = monthRange(cutoffMonth);
  if (range === null) return [];
  const months: string[] = [];
  let month: string | null = range.end === cutoff ? cutoffMonth : shiftMonth(cutoffMonth, -1);
  while (month !== null && months.length < count) {
    months.push(month);
    month = shiftMonth(month, -1);
  }
  return months;
}

/** Of `months` (YYYY-MM), those the workspace holds whole: `firstDay` and
 *  `lastDay` are the first and the newest day it has billing data for. A
 *  month the data starts or stops inside would be averaged as a whole one,
 *  and a workspace synced from the 16th would get budgets half too small. */
export function monthsHeldWhole(months: readonly string[], firstDay: string, lastDay: string): string[] {
  return months.filter((month) => {
    const range = monthRange(month);
    return range !== null && firstDay <= range.start && lastDay >= range.end;
  });
}

/** `amount` rounded up to two significant digits, and never finer than a
 *  cent: 1,357.40 becomes 1,400, 96.03 becomes 97. A budget is a round number
 *  someone agreed on, not a measurement. */
export function roundUpBudget(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const step = Math.max(10 ** (Math.floor(Math.log10(amount)) - 1), 0.01);
  // The division can land a hair above a whole step (0.3 / 0.1); that hair is
  // not a reason to round one step further.
  const steps = Math.ceil(amount / step - 1e-9);
  return Number((steps * step).toFixed(2));
}

/** The name of a budget suggested for a value: the first of `candidates` (its
 *  label, then whatever stands in for one) that leaves a name once put on one
 *  line and cut to the length a save accepts. A save refuses a name holding a
 *  control character or nothing but spaces (validateBudgets), and one refused
 *  name fails every budget saved with it. */
export function suggestedBudgetName(...candidates: readonly string[]): string {
  for (const candidate of candidates) {
    let oneLine = '';
    for (const ch of candidate) oneLine += ch < ' ' || ch === '\u007f' ? ' ' : ch;
    const name = oneLine.trim().slice(0, MAX_BUDGET_NAME_LENGTH).trim();
    if (name.length > 0) return name;
  }
  return 'Budget';
}

/** Whether a month's values hold any spend. A month without is left out of
 *  the average {@link suggestBudgets} takes, so whoever names the months an
 *  average is over asks the same question. */
export function holdsSpend(month: readonly ValueMonthCost[]): boolean {
  return month.some(v => v.cost > 0);
}

/** A budget per value of one dimension, costliest first, from what each cost
 *  in `months` (one list per month read). The average is over the months
 *  that hold any spend, so a workspace with one month of history is not
 *  averaged over three; a value absent from one of them cost nothing in it.
 *  A value that nets to nothing or to a credit gets no budget, and neither do
 *  the charges with no value for the dimension. */
export function suggestBudgets(
  months: readonly (readonly ValueMonthCost[])[],
  { headroom = SUGGESTION_HEADROOM, limit = SUGGESTIONS_PER_DIMENSION }: { readonly headroom?: number; readonly limit?: number } = {},
): BudgetSuggestion[] {
  const withSpend = months.filter(holdsSpend);
  if (withSpend.length === 0) return [];
  const totals = new Map<string, { label: string; total: number }>();
  for (const month of withSpend) {
    for (const { value, label, cost } of month) {
      if (value === '') continue;
      const entry = totals.get(value);
      if (entry === undefined) totals.set(value, { label, total: cost });
      else entry.total += cost;
    }
  }
  return [...totals.entries()]
    .map(([value, { label, total }]) => ({ value, label, averageMonth: total / withSpend.length }))
    .filter(s => s.averageMonth > 0)
    .sort((a, b) => b.averageMonth - a.averageMonth)
    .slice(0, limit)
    .map(s => ({ ...s, monthlyAmount: roundUpBudget(s.averageMonth * (1 + headroom)) }))
    .filter(s => s.monthlyAmount > 0);
}
