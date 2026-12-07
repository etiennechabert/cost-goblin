// Where a period's spend will end, from its spend so far and the recent daily
// run rate. Pure and free of Node imports: the renderer's burndown widget, the
// main process and the MCP server all forecast through it.
import { asDollars } from '../types/branded.js';
import type { DateString, Dollars } from '../types/branded.js';

const DAY_MS = 86_400_000;

/** The days, ending at `asOf`, whose median is the daily run rate. A week, so
 *  weekdays and weekends are both in it. */
export const FORECAST_RATE_DAYS = 7;

/** The days, ending at `asOf`, whose 10th and 90th percentile give the range. */
export const FORECAST_RANGE_DAYS = 28;

const RANGE_LOW_QUANTILE = 0.1;
const RANGE_HIGH_QUANTILE = 0.9;

/** One day's total spend. A day with no spend may be left out. */
export interface ForecastDay {
  readonly date: string;
  readonly total: number;
}

export interface PeriodForecastInput {
  /** Daily totals in any order. A day missing between the first one given and
   *  `asOf` had no spend. Give the days before the period too, back to
   *  {@link FORECAST_RANGE_DAYS} before `asOf`: the run rate reads the days up
   *  to `asOf`, whichever period they fall in. */
  readonly days: readonly ForecastDay[];
  readonly period: { readonly start: DateString; readonly end: DateString };
  /** The newest day whose billing data is in (the freshness cutoff). Days
   *  after it are ignored. */
  readonly asOf: DateString;
  /** A day the workspace is known to have billing data from, when `days` is
   *  one scope of it (a team, a service): such a scope's days start at its
   *  first spend, not where its history does. From this day on, a day `days`
   *  leaves out had no spend, so a charge that is the scope's only one is not
   *  taken for its daily rate. Left out, the history starts at the first day
   *  given. */
  readonly historyStart?: DateString | undefined;
}

export type PeriodForecast =
  /** `asOf` is the period's last day or later: the total is known. */
  | { readonly status: 'complete'; readonly actual: Dollars }
  | {
      readonly status: 'projected';
      /** Spend in the period through `asOf`. */
      readonly actual: Dollars;
      /** `actual` plus `dailyRate` for each day left. */
      readonly total: Dollars;
      /** `actual` plus `lowRate` / `highRate` for each day left. */
      readonly low: Dollars;
      readonly high: Dollars;
      /** The median day of the {@link FORECAST_RATE_DAYS} days ending at `asOf`. */
      readonly dailyRate: Dollars;
      /** The 10th and 90th percentile day of the {@link FORECAST_RANGE_DAYS}
       *  days ending at `asOf`, moved out to `dailyRate` where it lies outside. */
      readonly lowRate: Dollars;
      readonly highRate: Dollars;
      /** Days of the period at or before `asOf`; 0 before it starts. */
      readonly elapsedDays: number;
      readonly remainingDays: number;
      /** How many days the run rate was read from: fewer than
       *  {@link FORECAST_RATE_DAYS} when the history is shorter. */
      readonly basisDays: number;
    }
  /** No day at or before `asOf`, or a period that can't be read. */
  | { readonly status: 'no-data' };

/** UTC midnight of a YYYY-MM-DD day in milliseconds; NaN for anything else.
 *  Date reads a day its month does not have as a day of the next month
 *  (February 30 as March 2), so a day counts only when it reads back as itself. */
export function dayMs(day: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return Number.NaN;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day ? Number.NaN : ms;
}

/** The value at quantile `q` (0..1) of `sorted`, interpolating between ranks. */
function quantile(sorted: readonly number[], q: number): number {
  const position = (sorted.length - 1) * q;
  const below = sorted[Math.floor(position)] ?? 0;
  const above = sorted[Math.ceil(position)] ?? below;
  return below + (above - below) * (position - Math.floor(position));
}

/** Where `period` will end, as of `asOf`. The spend so far is kept as it is, so
 *  a one-off charge counts once; each day left costs the median day of the last
 *  week. Charges that have not landed yet (a commitment purchase later in the
 *  month, a credit) are not predicted. */
export function forecastPeriod({ days, period, asOf, historyStart }: PeriodForecastInput): PeriodForecast {
  const startMs = dayMs(period.start);
  const endMs = dayMs(period.end);
  const asOfMs = dayMs(asOf);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || Number.isNaN(asOfMs) || endMs < startMs) return { status: 'no-data' };

  const totals = new Map<number, number>();
  let firstMs = Number.POSITIVE_INFINITY;
  let actual = 0;
  for (const day of days) {
    const ms = dayMs(day.date);
    if (Number.isNaN(ms) || ms > asOfMs) continue;
    totals.set(ms, (totals.get(ms) ?? 0) + day.total);
    if (ms < firstMs) firstMs = ms;
    if (ms >= startMs && ms <= endMs) actual += day.total;
  }
  if (totals.size === 0) return { status: 'no-data' };
  if (asOfMs >= endMs) return { status: 'complete', actual: asDollars(actual) };

  const historyMs = historyStart === undefined ? Number.NaN : dayMs(historyStart);
  if (historyMs < firstMs) firstMs = historyMs;

  /** The totals of the `count` days ending at `asOf`, sorted, without the days
   *  before the history starts: the first day given, or `historyStart`. */
  const trailing = (count: number): number[] => {
    const values: number[] = [];
    for (let ms = asOfMs; ms > asOfMs - count * DAY_MS && ms >= firstMs; ms -= DAY_MS) values.push(totals.get(ms) ?? 0);
    return values.sort((a, b) => a - b);
  };
  const rateDays = trailing(FORECAST_RATE_DAYS);
  const rangeDays = trailing(FORECAST_RANGE_DAYS);
  const dailyRate = quantile(rateDays, 0.5);
  const lowRate = Math.min(quantile(rangeDays, RANGE_LOW_QUANTILE), dailyRate);
  const highRate = Math.max(quantile(rangeDays, RANGE_HIGH_QUANTILE), dailyRate);

  const totalDays = Math.round((endMs - startMs) / DAY_MS) + 1;
  const elapsedDays = asOfMs < startMs ? 0 : Math.round((asOfMs - startMs) / DAY_MS) + 1;
  const remainingDays = totalDays - elapsedDays;
  return {
    status: 'projected',
    actual: asDollars(actual),
    total: asDollars(actual + dailyRate * remainingDays),
    low: asDollars(actual + lowRate * remainingDays),
    high: asDollars(actual + highRate * remainingDays),
    dailyRate: asDollars(dailyRate),
    lowRate: asDollars(lowRate),
    highRate: asDollars(highRate),
    elapsedDays,
    remainingDays,
    basisDays: rateDays.length,
  };
}
