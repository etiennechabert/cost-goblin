import type { DateString, Dollars } from './branded.js';
import type { FilterMap } from './query.js';
import type { PeriodForecast } from '../forecast/period-forecast.js';

/** A monthly spending target for the whole bill or for part of it. */
export interface Budget {
  /** Stable id, a uuid the UI mints when the budget is created. */
  readonly id: string;
  readonly name: string;
  /** What the scope may cost in a calendar month, in the billing currency. */
  readonly monthlyAmount: Dollars;
  /** The spend the budget covers, as a dashboard filter: values of one
   *  dimension are OR-ed, dimensions AND-ed. Empty means the whole bill. */
  readonly filters: FilterMap;
}

/** budgets.yaml. A workspace without the file has no budgets. */
export interface BudgetsConfig {
  readonly budgets: readonly Budget[];
}

/** Where a budget stands in a month:
 *  - `under`: the month is over and cost no more than the budget.
 *  - `on-track`: even the high end of the forecast's range fits the budget.
 *  - `at-risk`: the forecast fits, the high end of its range does not.
 *  - `over-forecast`: the forecast is over the budget, the spend so far is not.
 *  - `over`: the spend, so far or for the whole month, is over the budget.
 *  - `no-data`: nothing to forecast from. */
export type BudgetStanding = 'under' | 'on-track' | 'at-risk' | 'over-forecast' | 'over' | 'no-data';

export type BudgetMonthStatus =
  | {
      readonly kind: 'forecast';
      /** The newest day of billing data the forecast counts from. */
      readonly asOf: DateString | null;
      readonly forecast: PeriodForecast;
      readonly standing: BudgetStanding;
    }
  /** The budget's own read failed (a filter on a dimension that is gone):
   *  the other budgets still answer. */
  | { readonly kind: 'error'; readonly message: string };

export interface BudgetStatus {
  readonly budget: Budget;
  readonly status: BudgetMonthStatus;
}

export interface BudgetStatusParams {
  /** The calendar month, YYYY-MM. */
  readonly month: string;
  readonly origin?: string | undefined;
}

export interface BudgetStatusResult {
  readonly month: string;
  /** One entry per budget, in budgets.yaml order. */
  readonly statuses: readonly BudgetStatus[];
}
