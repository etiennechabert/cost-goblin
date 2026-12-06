// The reads a forecast needs, and which day it is "as of". The desktop handler
// and the MCP tool each bring their own way to read daily totals; the ranges
// and the as-of rule live here so both forecast alike.
import { asDateString } from '../types/branded.js';
import type { DateString } from '../types/branded.js';
import type { DateRange, FilterMap } from '../types/query.js';
import { FORECAST_RANGE_DAYS, forecastPeriod } from './period-forecast.js';
import type { ForecastDay, PeriodForecast } from './period-forecast.js';

const DAY_MS = 86_400_000;

/** How far back from the freshness cutoff the newest day of billing data is
 *  looked for. Older than this, the data is too stale to forecast from. */
const NEWEST_DAY_PROBE_DAYS = 14;

export interface ForecastParams {
  /** The period to forecast, in whole days: hour bounds are ignored. */
  readonly dateRange: DateRange;
  readonly filters: FilterMap;
  readonly origin?: string | undefined;
}

export interface ForecastResult {
  /** The newest day of billing data the forecast counts from; null when there
   *  is none to read. */
  readonly asOf: DateString | null;
  readonly forecast: PeriodForecast;
}

/** Daily totals for `range` (which ends at or before the freshness cutoff)
 *  under `filters`. A day with no spend may be left out. */
export type DailyTotalsReader = (range: DateRange, filters: FilterMap) => Promise<readonly ForecastDay[]>;

function shiftDay(day: DateString, days: number): DateString {
  return asDateString(new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10));
}

function newestDay(days: readonly ForecastDay[]): string | null {
  let newest: string | null = null;
  for (const day of days) {
    if (newest === null || day.date > newest) newest = day.date;
  }
  return newest;
}

function isDay(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/** Where `period` will end under `filters`, reading no day after `cutoff` (the
 *  cost scope's freshness cutoff).
 *
 *  The forecast counts from the newest day the workspace has billing data for,
 *  filters aside: a filtered scope that stopped spending mid-month is then
 *  forecast from its quiet days, while a workspace that has not synced for a
 *  week is forecast from its last synced day rather than from a week of
 *  zeros. */
export async function computeForecast(
  { period, filters, cutoff }: { readonly period: DateRange; readonly filters: FilterMap; readonly cutoff: DateString },
  readDailyTotals: DailyTotalsReader,
): Promise<ForecastResult> {
  if (!isDay(period.start) || !isDay(period.end) || !isDay(cutoff) || period.end < period.start) {
    return { asOf: null, forecast: { status: 'no-data' } };
  }
  const readEnd = period.end < cutoff ? period.end : cutoff;
  const readStart = shiftDay(period.start < cutoff ? period.start : cutoff, -FORECAST_RANGE_DAYS);
  const scoped = await readDailyTotals({ start: readStart, end: readEnd }, filters);

  // The scoped read already is the workspace's newest days when nothing
  // filters it and it runs up to the cutoff.
  const unfilteredToCutoff = Object.keys(filters).length === 0 && readEnd === cutoff;
  const probe = unfilteredToCutoff
    ? scoped
    : await readDailyTotals({ start: shiftDay(cutoff, -(NEWEST_DAY_PROBE_DAYS - 1)), end: cutoff }, {});
  const newest = [newestDay(probe), newestDay(scoped)].reduce<string | null>(
    (a, b) => (a === null || (b !== null && b > a) ? b : a),
    null,
  );
  if (newest === null) return { asOf: null, forecast: { status: 'no-data' } };

  const asOf = asDateString(newest);
  return { asOf, forecast: forecastPeriod({ days: scoped, period, asOf }) };
}
