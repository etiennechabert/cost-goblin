import type { DateString } from '../types/branded.js';
import type { DigestDayRange, DigestGranularity } from '../types/digest.js';
import { formatPeriodLabel, periodEnd, periodStart, shiftPeriodStart } from '../query/periods.js';
import { addDays, countDays } from './days.js';

/** How far before a period the scan reads. Nine weeks: eight earlier
 *  occurrences of each weekday, and the same day of the two months before
 *  (the recurring-charge check), for every day of the period. */
export const DIGEST_LOOKBACK_DAYS = 63;

/** How many periods the strip above the digest shows. */
export const DIGEST_HISTORY_PERIODS = 12;

/** How many periods after the shown one the strip keeps in view, when there
 *  are that many. */
const HISTORY_PERIODS_AHEAD = 3;

export interface DigestWindow {
  readonly granularity: DigestGranularity;
  readonly period: DigestDayRange & { readonly label: string };
  /** The period before it, whole. */
  readonly previousPeriod: DigestDayRange;
  /** The days the scan reads: the lookback, then the period up to the newest
   *  settled day. Null when the period starts after that day. */
  readonly scan: DigestDayRange | null;
  /** The days the strip's totals cover. */
  readonly history: DigestDayRange;
}

/** The periods a digest of `day`'s week or month reads. `newestDay` is the
 *  newest settled day: nothing after it is read. */
export function digestWindow(granularity: DigestGranularity, day: DateString, newestDay: DateString): DigestWindow {
  const start = periodStart(day, granularity);
  const end = periodEnd(day, granularity);
  const previousStart = shiftPeriodStart(start, granularity, -1);
  const scanEnd = end < newestDay ? end : newestDay;

  const newestPeriodStart = periodStart(newestDay, granularity);
  const ahead = shiftPeriodStart(start, granularity, HISTORY_PERIODS_AHEAD);
  const lastHistoryStart = ahead < newestPeriodStart ? ahead : newestPeriodStart;
  const lastHistoryEnd = periodEnd(lastHistoryStart, granularity);

  return {
    granularity,
    period: { start, end, label: formatPeriodLabel(start, granularity) },
    previousPeriod: { start: previousStart, end: periodEnd(previousStart, granularity) },
    scan: start > newestDay ? null : { start: addDays(start, -DIGEST_LOOKBACK_DAYS), end: scanEnd },
    history: {
      start: shiftPeriodStart(lastHistoryStart, granularity, -(DIGEST_HISTORY_PERIODS - 1)),
      end: lastHistoryEnd < newestDay ? lastHistoryEnd : newestDay,
    },
  };
}

/** The days of the previous period a period counted through `comparedThrough`
 *  is compared with: the whole previous period once this one is over, else
 *  as many days from its start (never past its end: the 31st of a month has
 *  no counterpart in a 30-day one). */
export function comparablePrevious(window: DigestWindow, comparedThrough: DateString): DigestDayRange {
  if (comparedThrough >= window.period.end) return window.previousPeriod;
  const days = countDays({ start: window.period.start, end: comparedThrough });
  const end = addDays(window.previousPeriod.start, days - 1);
  return {
    start: window.previousPeriod.start,
    end: end < window.previousPeriod.end ? end : window.previousPeriod.end,
  };
}
