// Every budget's standing for one month. The desktop handler and the MCP tool
// each bring their own daily-totals reader, as for a single forecast.
import type { DateString } from '../types/branded.js';
import type { Budget, BudgetStatus, BudgetStatusResult } from '../types/budgets.js';
import type { DateRange, FilterMap } from '../types/query.js';
import { computeForecast } from '../forecast/compute-forecast.js';
import type { DailyTotalsReader } from '../forecast/compute-forecast.js';
import { isQueryCancelled } from '../query/cancellation.js';
import { budgetStanding, monthRange } from './standing.js';

/** A reader that answers a repeated read from the first one: every filtered
 *  budget asks for the same unfiltered days to find the workspace's newest.
 *  A read that failed is not kept: the failure can be the query engine's and
 *  not the read's (it stopped and is restarting), and kept, it would be the
 *  answer to every budget after the one that met it. */
function memoized(read: DailyTotalsReader): DailyTotalsReader {
  const reads = new Map<string, ReturnType<DailyTotalsReader>>();
  return (range: DateRange, filters: FilterMap) => {
    const key = JSON.stringify([range.start, range.end, filters]);
    const kept = reads.get(key);
    if (kept !== undefined) return kept;
    const pending = read(range, filters);
    reads.set(key, pending);
    pending.catch(() => {
      if (reads.get(key) === pending) reads.delete(key);
    });
    return pending;
  };
}

/** Where each budget stands in `month` (YYYY-MM), reading no day after
 *  `cutoff`. One budget at a time, so a workspace with many budgets does not
 *  flood the query engine. A budget whose read fails (a filter on a dimension
 *  that no longer exists) reports the error as its own status; a cancelled
 *  query rejects the whole call instead, for the caller to drop.
 *  @throws {RangeError} when `month` is not a YYYY-MM month */
export async function computeBudgetStatuses(
  { budgets, month, cutoff }: { readonly budgets: readonly Budget[]; readonly month: string; readonly cutoff: DateString },
  readDailyTotals: DailyTotalsReader,
): Promise<BudgetStatusResult> {
  const period = monthRange(month);
  if (period === null) throw new RangeError(`Not a month (YYYY-MM): ${month}`);
  const read = memoized(readDailyTotals);
  const statuses: BudgetStatus[] = [];
  for (const budget of budgets) {
    try {
      const { asOf, forecast } = await computeForecast({ period, filters: budget.filters, cutoff }, read);
      statuses.push({ budget, status: { kind: 'forecast', asOf, forecast, standing: budgetStanding(budget.monthlyAmount, forecast) } });
    } catch (err) {
      if (isQueryCancelled(err)) throw err;
      statuses.push({ budget, status: { kind: 'error', message: err instanceof Error ? err.message : String(err) } });
    }
  }
  return { month, statuses };
}
