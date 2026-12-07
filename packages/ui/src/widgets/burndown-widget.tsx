import { useMemo } from 'react';
import { useCostApi } from '../hooks/use-cost-api.js';
import { useQuery } from '../hooks/use-query.js';
import { BurndownChart } from '../components/burndown-chart.js';
import { CoinRainLoader } from '../components/coin-rain-loader.js';
import { formatDollars } from '../components/format.js';
import { FORECAST_RATE_DAYS } from '@costgoblin/core/browser';
import type { DailyCostsResult, DateRange, ForecastResult } from '@costgoblin/core/browser';
import type { WidgetCommonProps } from './widget.js';
import { filtersKey, TOTALS_GROUP_BY } from './widget.js';
import { toCumulative, type CumulativePoint } from '../lib/day-series.js';
import { daysBetween } from '../lib/dates.js';

const PROJECTION_NOTE = `Spend so far, plus the median day of the last ${String(FORECAST_RATE_DAYS)} days for each day left.`;

/** Where the period ends, on the chart's own cumulative line. */
type PeriodEnd =
  | { readonly kind: 'projected'; readonly points: readonly CumulativePoint[]; readonly total: number; readonly low: number; readonly high: number }
  | { readonly kind: 'complete'; readonly points: readonly CumulativePoint[]; readonly total: number }
  | { readonly kind: 'unknown'; readonly points: readonly CumulativePoint[] };

/** The forecast laid on the chart's cumulative points. The line is carried to
 *  the forecast's as-of day (days with no spend are absent from the series),
 *  and the projection continues from the line's own last value, so the two
 *  meet even if the forecast read the data a moment apart. */
function periodEnd(points: readonly CumulativePoint[], periodStart: string, result: ForecastResult | null): PeriodEnd {
  const last = points.at(-1);
  if (last === undefined || result === null) return { kind: 'unknown', points };
  const { asOf, forecast } = result;
  if (forecast.status === 'complete') return { kind: 'complete', points, total: last.cumulative };
  if (forecast.status !== 'projected' || asOf === null) return { kind: 'unknown', points };
  const asOfIndex = daysBetween(periodStart, asOf) - 1;
  const carried = asOfIndex > last.dayIndex ? [...points, { dayIndex: asOfIndex, date: asOf, cumulative: last.cumulative }] : points;
  return {
    kind: 'projected',
    points: carried,
    total: last.cumulative + forecast.dailyRate * forecast.remainingDays,
    low: last.cumulative + forecast.lowRate * forecast.remainingDays,
    high: last.cumulative + forecast.highRate * forecast.remainingDays,
  };
}

/** The gap to the budget, in the tone of how the period stands against it:
 *  over, under, or under with a likely range whose high end is over. */
function budgetGap(end: PeriodEnd, budget: number | undefined): { readonly text: string; readonly tone: string } | null {
  if (end.kind === 'unknown' || budget === undefined || budget <= 0) return null;
  const gap = end.total - budget;
  if (gap > 0) return { text: `${formatDollars(gap)} over`, tone: 'text-negative' };
  const under = `${formatDollars(-gap)} under`;
  if (end.kind === 'projected' && end.high > budget) {
    return { text: `${under}, up to ${formatDollars(end.high - budget)} over`, tone: 'text-warning' };
  }
  return { text: under, tone: 'text-positive' };
}

/** "Projected $12.4k · likely $11.8k to $13.1k · $400.00 over": where the
 *  period ends, the range it is likely to end in, and the gap to the budget
 *  when one is set. The range is written out because the chart's band can be
 *  a few pixels tall: its height is the days left, on an axis the previous
 *  period can stretch many times over. Days that all cost the same have none. */
function EndLabel({ end, budget }: Readonly<{ end: PeriodEnd; budget: number | undefined }>) {
  if (end.kind === 'unknown') return <>Pacing</>;
  const parts = [`${end.kind === 'projected' ? 'Projected' : 'Total'} ${formatDollars(end.total)}`];
  if (end.kind === 'projected') {
    const low = formatDollars(end.low);
    const high = formatDollars(end.high);
    if (low !== high) parts.push(`likely ${low} to ${high}`);
  }
  const gap = budgetGap(end, budget);
  return (
    <>
      {parts.join(' · ')}
      {gap !== null && <>{' · '}<span data-testid="burndown-budget-gap" className={`font-medium ${gap.tone}`}>{gap.text}</span></>}
    </>
  );
}

export function BurndownWidget({ spec, dateRange, previousDateRange, calendarPeriod, globalFilters }: WidgetCommonProps) {
  const api = useCostApi();
  const budget = spec.type === 'burndown' ? spec.budget : undefined;
  const fk = filtersKey(globalFilters);

  // A range that ends in the future ("This month", or a custom range with a
  // later end) reaches the widget cut at the newest day the freshness lag
  // allows, with the period picked beside it. Its pacing is the whole
  // period's: the axis runs to the period's last day, the forecast says where
  // it ends, and it is compared with the period before. Any other range is
  // paced as picked, against the days just before it. A range zoomed to hours
  // keeps the hour bounds of its comparison: the same hours before it, not the
  // whole days they fall on.
  const toDate = dateRange.startHour === undefined && calendarPeriod?.period.start === dateRange.start ? calendarPeriod : null;
  const periodEndDay = toDate?.period.end ?? dateRange.end;
  const comparison: DateRange = toDate === null ? previousDateRange : toDate.previous;

  // Pacing is a per-day concept; always query the daily tier so the hourly
  // toggle (which constrains the range and emits sub-day buckets) can't distort
  // the cumulative curve.
  const curQuery = useQuery<DailyCostsResult>(
    () => api.queryDailyCosts({ groupBy: TOTALS_GROUP_BY, dateRange, filters: globalFilters, granularity: 'daily', origin: 'widget:burndown' }),
    [dateRange.start, dateRange.end, dateRange.startHour, dateRange.endHour, fk, api],
  );

  const prevQuery = useQuery<DailyCostsResult>(
    () => api.queryDailyCosts({ groupBy: TOTALS_GROUP_BY, dateRange: comparison, filters: globalFilters, granularity: 'daily', origin: 'widget:burndown/prev' }),
    [comparison.start, comparison.end, comparison.startHour, comparison.endHour, fk, api],
  );

  const forecastQuery = useQuery<ForecastResult>(
    () => api.queryForecast({ dateRange: { start: dateRange.start, end: periodEndDay }, filters: globalFilters, origin: 'widget:burndown/forecast' }),
    [dateRange.start, periodEndDay, fk, api],
  );

  const totalDays = daysBetween(dateRange.start, periodEndDay);
  const current = useMemo(
    () => (curQuery.status === 'success' ? toCumulative(curQuery.data.days.map(d => ({ date: d.date, total: d.total })), dateRange.start) : []),
    [curQuery, dateRange.start],
  );
  // A previous month can be longer than this one: its days past this period's
  // last have no position on the axis.
  const previous = useMemo(
    () => (prevQuery.status === 'success'
      ? toCumulative(prevQuery.data.days.map(d => ({ date: d.date, total: d.total })), comparison.start).filter(p => p.dayIndex < totalDays)
      : null),
    [prevQuery, comparison.start, totalDays],
  );

  const end = useMemo(
    () => periodEnd(current, dateRange.start, forecastQuery.status === 'success' ? forecastQuery.data : null),
    [current, dateRange.start, forecastQuery],
  );

  if (spec.type !== 'burndown') return null;

  const title = spec.title ?? 'Cumulative spend · pacing';

  if (curQuery.status === 'loading') return (
    <div className="rounded-xl border border-border bg-bg-secondary/50 px-4 py-4">
      <CoinRainLoader height={260} count={5} />
    </div>
  );

  if (curQuery.status === 'error') return (
    <div className="rounded-xl border border-border bg-bg-secondary/50 px-4 py-4">
      <div className="text-sm font-medium text-text-secondary mb-2">{title}</div>
      <div className="flex items-center justify-center h-[240px] text-xs text-warning">Query failed: {curQuery.error.message}</div>
    </div>
  );

  if (current.length === 0) return (
    <div className="rounded-xl border border-border bg-bg-secondary/50 px-4 py-4">
      <div className="text-sm font-medium text-text-secondary mb-2">{title}</div>
      <div className="flex items-center justify-center h-[240px] text-xs text-text-muted">No spend in range.</div>
    </div>
  );

  return (
    <BurndownChart
      current={end.points}
      previous={previous}
      totalDays={totalDays}
      projected={end.kind === 'projected' ? end.total : null}
      projectedRange={end.kind === 'projected' ? { low: end.low, high: end.high } : undefined}
      projectionNote={PROJECTION_NOTE}
      budget={budget}
      periodStart={dateRange.start}
      previousStart={comparison.start}
      previousEnd={comparison.end}
      title={title}
      subtitle={<EndLabel end={end} budget={budget} />}
    />
  );
}
