import type { DateString } from '../types/branded.js';
import { asDateString } from '../types/branded.js';
import type { DigestDayRange } from '../types/digest.js';

/**
 * UTC day arithmetic for the digest. Billing days are UTC (see
 * CHARGE_PERIOD_START_UTC_SQL), so nothing here reads a local-time getter.
 */

const DAY_MS = 86_400_000;

/** Throws on anything that is not a `YYYY-MM-DD` day: a NaN would never
 *  advance the loops below. */
function toUtcMs(day: string): number {
  const [year, month, date] = day.split('-').map(Number);
  const ms = Date.UTC(year ?? Number.NaN, (month ?? Number.NaN) - 1, date ?? Number.NaN);
  if (!Number.isFinite(ms)) throw new Error(`Invalid date: ${day}`);
  return ms;
}

function fromUtcMs(ms: number): DateString {
  return asDateString(new Date(ms).toISOString().slice(0, 10));
}

/** The day `days` after `day` (before it, when negative). */
export function addDays(day: string, days: number): DateString {
  return fromUtcMs(toUtcMs(day) + days * DAY_MS);
}

/** How many days the range holds, both ends counted. 0 when it ends before it
 *  starts. */
export function countDays(range: DigestDayRange): number {
  return Math.max(0, Math.round((toUtcMs(range.end) - toUtcMs(range.start)) / DAY_MS) + 1);
}

/** Every day of the range, oldest first. */
export function daysOf(range: DigestDayRange): DateString[] {
  const days: DateString[] = [];
  const end = toUtcMs(range.end);
  for (let ms = toUtcMs(range.start); ms <= end; ms += DAY_MS) days.push(fromUtcMs(ms));
  return days;
}

/** The same day of the month `months` months earlier, pulled back to that
 *  month's last day when it is shorter: the 31st of March gives the 28th (or
 *  29th) of February. */
export function sameDayMonthsBefore(day: string, months: number): DateString {
  const date = new Date(toUtcMs(day));
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() - months;
  // Day 0 of the month after is the last day of the target month.
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fromUtcMs(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
}
