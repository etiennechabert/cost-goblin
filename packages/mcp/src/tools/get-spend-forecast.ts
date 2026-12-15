import {
  asDateString,
  asDimensionId,
  buildDailyCostsQuery,
  computeForecast,
  daysBefore,
  FORECAST_RANGE_DAYS,
  FORECAST_RATE_DAYS,
  freshnessCutoff,
  logger,
} from '@costgoblin/core';
import type { DateRange, DateString, FilterMap, ForecastDay } from '@costgoblin/core';
import type { McpContext } from '../context.js';
import type { MetaField, StructuredResult } from '../formatters/result.js';
import { buildQueryContextOpts, computeDataCoverage, resolveFormat, structuredToolResult, toDateRange, toFilterMap, toNum, toStr, toolError } from './tool-helpers.js';

/** Each read only uses the day totals; Service is always in the rollup grain. */
const TOTALS_GROUP_BY = asDimensionId('service');

const METHOD_NOTE = `*Forecast = spend so far + the median day of the last ${String(FORECAST_RATE_DAYS)} days for each day left. `
  + `The range puts each day left at the 10th and 90th percentile day of the last ${String(FORECAST_RANGE_DAYS)} days. `
  + 'A one-off charge that has not landed yet (a commitment purchase, a credit) is not predicted.*';

/** The calendar month holding `day`. */
function monthOf(day: DateString): DateRange {
  const [year, month] = [Number(day.slice(0, 4)), Number(day.slice(5, 7))];
  return {
    start: asDateString(`${day.slice(0, 7)}-01`),
    end: asDateString(new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)),
  };
}

/** Whether a YYYY-MM-DD `day` is one its month has: Date reads February 30 as
 *  March 2. */
function isCalendarDay(day: string): boolean {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

/** Day totals for a range under filters, read as query_daily_costs reads them.
 *  get_spend_forecast's reader, and get_budgets'. */
export async function readDailyTotals(ctx: McpContext, dateRange: DateRange, filters: FilterMap): Promise<ForecastDay[]> {
  const { opts, empty } = await buildQueryContextOpts(ctx, dateRange);
  if (empty) return [];
  const { sql, params } = buildDailyCostsQuery({ groupBy: TOTALS_GROUP_BY, dateRange, filters }, opts);
  const totals = new Map<string, number>();
  for (const row of await ctx.runPreparedQuery(sql, params)) {
    const date = toStr(row['date']);
    totals.set(date, (totals.get(date) ?? 0) + toNum(row['cost']));
  }
  return [...totals].map(([date, total]) => ({ date, total }));
}

export async function getSpendForecast(
  ctx: McpContext,
  params: {
    dateRange?: { start: string; end: string } | undefined;
    filters?: Record<string, readonly string[]> | undefined;
    format?: string | undefined;
  },
): Promise<{ content: [{ type: 'text'; text: string }] }> {
  const format = resolveFormat(params.format);
  const { lagDays } = await ctx.getCostScope();
  const nowMs = ctx.now();
  const cutoff = freshnessCutoff(nowMs, lagDays);
  // Not capped at the freshness lag like the other tools' ranges: the period
  // runs past the newest data by design. The reads below stop at the cutoff.
  // The default is the month today is in, not the month of the cutoff. On a
  // month's first days the cutoff is still in the month before: the new month
  // has no readable day yet and is forecast from the days before it.
  const period = params.dateRange === undefined ? monthOf(asDateString(daysBefore(nowMs, 0))) : toDateRange(params.dateRange);
  // The forecast reads a period that is not one as "no data", which here would
  // send the caller to the coverage banner for a sync problem there is not.
  if (!isCalendarDay(period.start) || !isCalendarDay(period.end) || period.end < period.start) {
    return toolError(`dateRange ${period.start} to ${period.end} is not a period: both days must exist, and the end must not come before the start.`);
  }
  const filters = toFilterMap(params.filters);

  const { asOf, forecast } = await computeForecast({ period, filters, cutoff }, (range, f) => readDailyTotals(ctx, range, f));
  logger.info('get-spend-forecast', { period, status: forecast.status });

  const title = `Spend Forecast (${period.start} to ${period.end})`;
  // The days the forecast could read: the period's, up to the cutoff. (Days
  // are YYYY-MM-DD strings, which compare as dates.)
  const readable = { start: period.start, end: [period.end, cutoff].sort((a, b) => a.localeCompare(b))[0] ?? cutoff };
  const coverage = await computeDataCoverage(ctx, readable);
  if (forecast.status === 'no-data') {
    const result: StructuredResult = {
      title,
      coverage,
      notes: [`*No billing data to forecast ${period.start} to ${period.end} from${Object.keys(filters).length > 0 ? ' under these filters' : ''}. See coverage banner above for what is available.*`],
    };
    return structuredToolResult(result, format);
  }
  if (forecast.status === 'complete') {
    const result: StructuredResult = {
      title,
      coverage,
      meta: [{ label: 'Total', value: forecast.actual, type: 'currency' }],
      notes: ['*The period is over: this is its actual total, not a forecast.*'],
    };
    return structuredToolResult(result, format);
  }
  const meta: MetaField[] = [
    { label: 'Data through', value: asOf ?? '' },
    { label: 'Spent so far', value: forecast.actual, type: 'currency' },
    { label: 'Forecast', value: forecast.total, type: 'currency' },
    { label: 'Likely low', value: forecast.low, type: 'currency' },
    { label: 'Likely high', value: forecast.high, type: 'currency' },
    { label: 'Daily run rate', value: forecast.dailyRate, type: 'currency' },
    { label: 'Days left', value: forecast.remainingDays, type: 'number' },
  ];
  return structuredToolResult({ title, coverage, meta, notes: [METHOD_NOTE] }, format);
}
