import { asDateString, asDollars } from '../types/branded.js';
import type { DateString } from '../types/branded.js';
import type { DigestDayRange, DigestGranularity, DigestPeriodTotal } from '../types/digest.js';
import { forecastPeriod } from '../forecast/period-forecast.js';
import type { ForecastDay } from '../forecast/period-forecast.js';
import { formatPeriodLabel, periodEnd, periodStart, periodStartsInRange } from '../query/periods.js';

export interface DigestHistoryInput {
  /** The workspace's total per day over `range`, for the days that have data. */
  readonly days: readonly ForecastDay[];
  /** The days the strip covers: whole periods, the last one cut at
   *  `newestDay` when it is still running. */
  readonly range: DigestDayRange;
  readonly granularity: DigestGranularity;
  /** The newest day with data. A period that ends after it is still running,
   *  and gets a forecast. Null when the workspace has none. */
  readonly newestDay: DateString | null;
}

/** The strip above the digest: one total per period of `range`, from the
 *  first one with data on. A period still running at `newestDay` also gets
 *  the total it is on track for, read the way the burndown and budgets read
 *  it, so the strip doesn't show it as a drop. */
export function digestHistory({ days, range, granularity, newestDay }: DigestHistoryInput): DigestPeriodTotal[] {
  const totals = new Map<string, number>();
  for (const day of days) {
    const start = periodStart(asDateString(day.date), granularity);
    totals.set(start, (totals.get(start) ?? 0) + day.total);
  }
  if (totals.size === 0) return [];
  const out: DigestPeriodTotal[] = [];
  for (const start of periodStartsInRange(range, granularity)) {
    const total = totals.get(start);
    if (total === undefined && out.length === 0) continue;
    const period = { start, end: periodEnd(start, granularity) };
    out.push({ ...period, label: formatPeriodLabel(start, granularity), total: asDollars(total ?? 0), forecast: forecastOf(days, period, newestDay) });
  }
  return out;
}

function forecastOf(days: readonly ForecastDay[], period: DigestDayRange, newestDay: DateString | null): DigestPeriodTotal['forecast'] {
  if (newestDay === null || period.end <= newestDay || period.start > newestDay) return null;
  const forecast = forecastPeriod({ days, period, asOf: newestDay });
  return forecast.status === 'projected' ? forecast.total : null;
}
