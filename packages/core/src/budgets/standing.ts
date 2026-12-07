// Where a budget stands against a month's forecast, and the month's days.
// Pure, no Node imports: the Budgets page, the main process and the MCP
// server all read a budget the same way.
import { asDateString } from '../types/branded.js';
import type { BudgetStanding } from '../types/budgets.js';
import type { DateRange } from '../types/query.js';
import type { PeriodForecast } from '../forecast/period-forecast.js';

/** See {@link BudgetStanding}. A month that lands exactly on its budget is
 *  within it. */
export function budgetStanding(monthlyAmount: number, forecast: PeriodForecast): BudgetStanding {
  if (forecast.status === 'no-data') return 'no-data';
  if (forecast.actual > monthlyAmount) return 'over';
  if (forecast.status === 'complete') return 'under';
  if (forecast.total > monthlyAmount) return 'over-forecast';
  return forecast.high > monthlyAmount ? 'at-risk' : 'on-track';
}

/** The first and last day of a YYYY-MM month; null when it is not one. */
export function monthRange(month: string): DateRange | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (match === null) return null;
  const lastDay = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  return { start: asDateString(`${month}-01`), end: asDateString(`${month}-${String(lastDay).padStart(2, '0')}`) };
}

/** The YYYY-MM month `months` after `month` (negative goes back); null when
 *  `month` is not one. */
export function shiftMonth(month: string, months: number): string | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (match === null) return null;
  const shifted = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + months, 1));
  return `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}
