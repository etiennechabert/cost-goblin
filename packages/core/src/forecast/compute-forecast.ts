// The reads a forecast needs, and which day it is "as of". The desktop handler
// and the MCP tool each bring their own way to read daily totals; the ranges
// and the as-of rule live here so both forecast alike.
import { asDateString } from '../types/branded.js';
import type { DateString } from '../types/branded.js';
import type { DateRange, FilterMap } from '../types/query.js';
import { FORECAST_RANGE_DAYS, dayMs, forecastPeriod } from './period-forecast.js';
import type { ForecastDay, PeriodForecast } from './period-forecast.js';

const DAY_MS = 86_400_000;

/** How far back from the freshness cutoff the newest day of billing data is
 *  first looked for. A workspace synced less recently than this is rare: only
 *  then, and only under filters, are the older days read a second time. */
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

function isDay(value: string): boolean {
  return !Number.isNaN(dayMs(value));
}

/** The oldest and the newest day of `days`; null when it holds none. */
function daySpan(days: readonly ForecastDay[]): { readonly oldest: string; readonly newest: string } | null {
  let oldest: string | null = null;
  let newest: string | null = null;
  for (const { date } of days) {
    if (!isDay(date)) continue;
    if (oldest === null || date < oldest) oldest = date;
    if (newest === null || date > newest) newest = date;
  }
  return oldest === null || newest === null ? null : { oldest, newest };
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
  const filtered = Object.keys(filters).length > 0;
  let newest = daySpan(scoped)?.newest ?? null;
  let historyStart: DateString | undefined;
  if (filtered || readEnd !== cutoff) {
    const probeStart = shiftDay(cutoff, -(NEWEST_DAY_PROBE_DAYS - 1));
    let workspace = daySpan(await readDailyTotals({ start: probeStart, end: cutoff }, {}));
    // Nothing synced for two weeks. Unfiltered, the scoped read holds the
    // workspace's older days. Filtered, it holds the scope's only, and its
    // last day of spend is not the workspace's last synced day: the days
    // before the probe are read again without the filters.
    if (workspace === null && filtered) {
      workspace = daySpan(await readDailyTotals({ start: readStart, end: shiftDay(probeStart, -1) }, {}));
    }
    if (workspace !== null) {
      if (newest === null || workspace.newest > newest) newest = workspace.newest;
      // The workspace has data from this day on: a day the scope's own read
      // leaves out since then had no spend, even before the scope's first.
      historyStart = asDateString(workspace.oldest);
    }
  }
  if (newest === null) return { asOf: null, forecast: { status: 'no-data' } };

  const asOf = asDateString(newest);
  return { asOf, forecast: forecastPeriod({ days: scoped, period, asOf, historyStart }) };
}
