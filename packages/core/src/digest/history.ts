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
  /** The newest settled day. Null when the workspace has none: nothing is
   *  forecast then. */
  readonly newestDay: DateString | null;
}

/** The strip above the digest: one total per period of `range`, from the
 *  first one with data on. A period still running also gets the total it is
 *  on track for, read the way the burndown and budgets read it, so the strip
 *  doesn't show it as a drop. Like `computeForecast`, it counts from the
 *  newest day of `days` (up to `newestDay`), not from `newestDay` itself: a
 *  day after the last one with data is not taken for a day without spend. */
export function digestHistory({ days, range, granularity, newestDay }: DigestHistoryInput): DigestPeriodTotal[] {
  const totals = new Map<string, number>();
  let newestWithData: string | null = null;
  for (const day of days) {
    const start = periodStart(asDateString(day.date), granularity);
    totals.set(start, (totals.get(start) ?? 0) + day.total);
    if (newestDay !== null && day.date <= newestDay && (newestWithData === null || day.date > newestWithData)) newestWithData = day.date;
  }
  if (totals.size === 0) return [];
  const asOf = newestWithData === null ? null : asDateString(newestWithData);
  const out: DigestPeriodTotal[] = [];
  for (const start of periodStartsInRange(range, granularity)) {
    const total = totals.get(start);
    if (total === undefined && out.length === 0) continue;
    const period = { start, end: periodEnd(start, granularity) };
    out.push({ ...period, label: formatPeriodLabel(start, granularity), total: asDollars(total ?? 0), forecast: forecastOf(days, period, asOf) });
  }
  return out;
}

/** The forecast of `period` when it is still running at `asOf`, the newest
 *  day with data. */
function forecastOf(days: readonly ForecastDay[], period: DigestDayRange, asOf: DateString | null): DigestPeriodTotal['forecast'] {
  if (asOf === null || period.end <= asOf || period.start > asOf) return null;
  const forecast = forecastPeriod({ days, period, asOf });
  return forecast.status === 'projected' ? forecast.total : null;
}
