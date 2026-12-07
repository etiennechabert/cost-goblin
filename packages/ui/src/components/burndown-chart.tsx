import { useId, type ReactNode } from 'react';
import { localPoint } from '@visx/event';
import { useContainerWidth } from '../lib/use-container-width.js';
import { formatDollars, formatPercent, formatShortDate, signedDollars } from './format.js';
import { useChartTooltip, type ChartTooltipContent, type ChartTooltipRow } from './chart-tooltip.js';
import { cumulativeAt, projectedAt, type CumulativePoint } from '../lib/day-series.js';
import { shiftDay } from '../lib/dates.js';

const PLOT_H = 240;
const PAD_TOP = 16;
const PAD_BOTTOM = 26;
const PAD_LEFT = 56;
const PAD_RIGHT = 16;

const CURRENT_COLOR = 'var(--color-accent)';
const PREVIOUS_COLOR = 'var(--color-text-muted)';
const BUDGET_COLOR = 'var(--color-warning)';
const AT_RISK_COLOR = 'var(--color-warning)';
const OVER_COLOR = 'var(--color-negative)';

/** The alpha of the projection range's fill and outline. The part above a
 *  budget line is drawn stronger: it is what says the period is at risk, and
 *  can be a sliver. */
interface RangeStyle { readonly fill: number; readonly stroke: number }
const RANGE: RangeStyle = { fill: 0.12, stroke: 0.4 };
const RANGE_OVER: RangeStyle = { fill: 0.3, stroke: 0.8 };

/** Room kept above the budget line, so the over-budget zone shows as a strip
 *  even when nothing reaches it. */
const BUDGET_HEADROOM = 1.08;

export interface BurndownChartProps {
  readonly current: readonly CumulativePoint[];
  readonly previous?: readonly CumulativePoint[] | null;
  readonly totalDays: number;
  readonly projected?: number | null;
  /** The projection's likely range on the period's last day, drawn as a cone
   *  from the last data day. Only read with `projected`. */
  readonly projectedRange?: { readonly low: number; readonly high: number } | undefined;
  /** How the projection is computed, shown under the tooltip of a projected day. */
  readonly projectionNote?: string | undefined;
  readonly budget?: number | undefined;
  /** First day of the period (YYYY-MM-DD), for dates on the axis and tooltip. */
  readonly periodStart?: string | undefined;
  /** First day of the previous period, to date its tooltip row: it is the
   *  preceding N days, not necessarily a calendar month. */
  readonly previousStart?: string | undefined;
  /** Last day of the previous period. A calendar period can be shorter than
   *  the one it is compared with (February against March): past its end, the
   *  tooltip row keeps this date, since the total shown is that day's. */
  readonly previousEnd?: string | undefined;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
}

/** How the chart reads against its budget. Everything drawn above the budget
 *  line takes one color, so the chart says on its own how the period stands:
 *  nothing above the line is on track, an amber wedge is a range whose high
 *  end is over while the projection fits, and red is a projection or a spend
 *  that is over. */
interface BudgetView {
  readonly line: number;
  /** The color of what is drawn above the line. */
  readonly overColor: string;
  /** Whether the spend, the projection or its range reaches above the line. */
  readonly reachesOver: boolean;
}

/** The highest running total of a period, or 0 without one. A credit or a
 *  refund lowers the running total, so the last day's is not always the
 *  highest. */
function peakOf(points: readonly CumulativePoint[] | null | undefined): number {
  return (points ?? []).reduce((peak, p) => Math.max(peak, p.cumulative), 0);
}

function budgetView({ budget, current, projected, projectedRange }: BurndownChartProps): BudgetView | null {
  if (budget === undefined || budget <= 0) return null;
  const spent = current.at(-1)?.cumulative ?? 0;
  const hasProjection = projected !== null && projected !== undefined;
  const end = hasProjection ? projected : spent;
  const high = hasProjection && projectedRange !== undefined ? projectedRange.high : end;
  return {
    line: budget,
    overColor: spent > budget || end > budget ? OVER_COLOR : AT_RISK_COLOR,
    // The spend's highest day counts too: a spend that went over the line
    // before a credit brought it back is drawn only in the copy clipped to
    // the zone above the line.
    reachesOver: Math.max(peakOf(current), end, high) > budget,
  };
}

/** The color of this period's line at a value: the budget's over color above
 *  its line. */
function paceColor(view: BudgetView | null, value: number): string {
  return view !== null && value > view.line ? view.overColor : CURRENT_COLOR;
}

function linePath(points: readonly { readonly x: number; readonly y: number }[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${String(p.x)} ${String(p.y)}`).join(' ');
}

function dayLabel(periodStart: string | undefined, dayIndex: number): string {
  return periodStart === undefined ? `Day ${String(dayIndex + 1)}` : formatShortDate(shiftDay(periodStart, dayIndex));
}

/** The previous period's day at a calendar position, no later than its last. */
function previousDayLabel(previousStart: string, previousEnd: string | undefined, dayIndex: number): string {
  const day = shiftDay(previousStart, dayIndex);
  return formatShortDate(previousEnd !== undefined && day > previousEnd ? previousEnd : day);
}

/** This period's cumulative spend at a day: actual up to the last data day,
 *  the run-rate projection after it. */
function thisPeriodAt(
  { current, projected, totalDays }: BurndownChartProps,
  dayIndex: number,
): { readonly value: number; readonly projected: boolean } {
  const projectedValue = projected === null || projected === undefined ? null : projectedAt(current, projected, totalDays, dayIndex);
  return projectedValue === null
    ? { value: cumulativeAt(current, dayIndex), projected: false }
    : { value: projectedValue, projected: true };
}

/** The projection's range at a projected day, "low – high"; null on a day with
 *  actual spend or when the projection has no range. */
function projectedRangeAt({ current, projected, projectedRange, totalDays }: BurndownChartProps, dayIndex: number): string | null {
  if (projected === null || projected === undefined || projectedRange === undefined) return null;
  const low = projectedAt(current, projectedRange.low, totalDays, dayIndex);
  const high = projectedAt(current, projectedRange.high, totalDays, dayIndex);
  return low === null || high === null ? null : `${formatDollars(low)} – ${formatDollars(high)}`;
}

/** This period (actual, or the projection past the last data day) against the
 *  previous period at the same calendar position. */
function dayTooltip(props: BurndownChartProps, dayIndex: number): ChartTooltipContent {
  const { previous, periodStart, previousStart, previousEnd } = props;
  const thisPeriod = thisPeriodAt(props, dayIndex);
  const thisValue = thisPeriod.value;
  const thisColor = paceColor(budgetView(props), thisValue);
  const rows: ChartTooltipRow[] = [
    thisPeriod.projected
      ? { label: 'Projected', value: formatDollars(thisValue), color: thisColor, dashed: true }
      : { label: 'This period', value: formatDollars(thisValue), color: thisColor },
  ];
  const range = thisPeriod.projected ? projectedRangeAt(props, dayIndex) : null;
  if (range !== null) rows.push({ label: 'Likely range', value: range });
  if (previous !== null && previous !== undefined && previous.length > 0) {
    const prevValue = cumulativeAt(previous, dayIndex);
    const prevLabel = previousStart === undefined ? 'Previous period' : `Previous · ${previousDayLabel(previousStart, previousEnd, dayIndex)}`;
    rows.push({ label: prevLabel, value: formatDollars(prevValue), color: PREVIOUS_COLOR, dashed: true });
    const diff = thisValue - prevValue;
    rows.push({
      label: 'Difference',
      value: prevValue > 0 ? `${signedDollars(diff)} (${formatPercent((diff / prevValue) * 100)})` : signedDollars(diff),
    });
  }
  const title = periodStart === undefined
    ? `Day ${String(dayIndex + 1)}`
    : `${dayLabel(periodStart, dayIndex)} · day ${String(dayIndex + 1)}`;
  return {
    key: String(dayIndex),
    title,
    rows,
    ...(thisPeriod.projected && props.projectionNote !== undefined ? { note: props.projectionNote } : {}),
  };
}

function LegendSwatch({ color, dashed }: { readonly color: string; readonly dashed: boolean }) {
  return <span className={`inline-block w-3 border-t-2 ${dashed ? 'border-dashed' : ''}`} style={{ borderColor: color }} />;
}

export function BurndownChart(props: BurndownChartProps) {
  const [ref, width] = useContainerWidth();
  const lastDayIndex = props.current.at(-1)?.dayIndex ?? 0;
  const showsProjection = props.projected !== null && props.projected !== undefined && lastDayIndex < props.totalDays - 1;
  const showsPrevious = props.previous !== null && props.previous !== undefined && props.previous.length > 1;
  const view = budgetView(props);
  return (
    <div ref={ref} className="rounded-xl border border-border bg-bg-secondary/50 px-4 py-4">
      <div className="flex items-center justify-between mb-2">
        <div className="text-sm font-medium text-text-secondary">{props.title}</div>
        {props.subtitle !== undefined && props.subtitle !== null && (
          <span data-testid="burndown-subtitle" className="text-[11px] text-text-muted">{props.subtitle}</span>
        )}
      </div>
      {width > 10 && <BurndownSvg {...props} width={width} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 text-[11px] text-text-muted">
        <span className="flex items-center gap-1.5"><LegendSwatch color={CURRENT_COLOR} dashed={false} />This period</span>
        {showsPrevious && <span className="flex items-center gap-1.5"><LegendSwatch color={PREVIOUS_COLOR} dashed />Previous period</span>}
        {showsProjection && <span className="flex items-center gap-1.5"><LegendSwatch color={CURRENT_COLOR} dashed />Projection</span>}
        {view !== null && <span className="flex items-center gap-1.5"><LegendSwatch color={BUDGET_COLOR} dashed />Budget</span>}
        {view?.reachesOver === true && (
          <span className="flex items-center gap-1.5"><LegendSwatch color={view.overColor} dashed={false} />Over budget</span>
        )}
      </div>
    </div>
  );
}

function BurndownSvg(props: BurndownChartProps & { readonly width: number }) {
  const { current, previous, totalDays, projected, projectedRange, periodStart, width } = props;
  const tooltip = useChartTooltip();
  const clipId = useId();
  const view = budgetView(props);
  const innerW = Math.max(width - PAD_LEFT - PAD_RIGHT, 40);
  const plotH = PLOT_H - PAD_TOP - PAD_BOTTOM;
  const baseline = PLOT_H - PAD_BOTTOM;
  const lastDay = Math.max(totalDays - 1, 1);

  const curMax = current.length > 0 ? (current.at(-1)?.cumulative ?? 0) : 0;
  const hasProjection = projected !== null && projected !== undefined;
  const rangeHigh = hasProjection && projectedRange !== undefined ? projectedRange.high : 0;
  // Each line's highest day, not its last: a line a credit brought down
  // would otherwise run off the top of the plot.
  const yMax = Math.max(peakOf(current), peakOf(previous), projected ?? 0, rangeHigh, view === null ? 0 : view.line * BUDGET_HEADROOM, 1);

  const xOf = (idx: number): number => PAD_LEFT + (idx / lastDay) * innerW;
  const yOf = (v: number): number => baseline - (v / yMax) * plotH;

  const curPts = current.map(p => ({ x: xOf(p.dayIndex), y: yOf(p.cumulative) }));
  const prevPts = (previous ?? []).map(p => ({ x: xOf(p.dayIndex), y: yOf(p.cumulative) }));
  const todayIdx = current.length > 0 ? (current.at(-1)?.dayIndex ?? 0) : 0;
  const lastCur = curPts.at(-1);

  const hoveredDay = tooltip.active === null ? null : Number(tooltip.active.key);
  const hoveredValue = hoveredDay === null ? 0 : thisPeriodAt(props, hoveredDay).value;
  const projectedEnd = projected ?? null;

  /** The projection's likely range, then its line, then the spend so far.
   *  The axis starts at $0, so a range below it (a scope that nets to a
   *  credit) is held there. The outline keeps a range of a few pixels readable
   *  as a wedge. A range with no height gets none: its edges would run along
   *  the projection and fill the gaps of its dashes. */
  function paceMarks(color: string, range: RangeStyle, rangeTestId: string | undefined): ReactNode {
    return (
      <>
        {lastCur !== undefined && hasProjection && projectedRange !== undefined && todayIdx < lastDay && (
          <polygon
            data-testid={rangeTestId}
            points={`${String(lastCur.x)},${String(lastCur.y)} ${String(xOf(lastDay))},${String(yOf(Math.max(projectedRange.high, 0)))} ${String(xOf(lastDay))},${String(yOf(Math.max(projectedRange.low, 0)))}`}
            fill={`rgb(from ${color} r g b / ${String(range.fill)})`}
            stroke={Math.max(projectedRange.high, 0) > Math.max(projectedRange.low, 0) ? `rgb(from ${color} r g b / ${String(range.stroke)})` : 'none'}
            strokeWidth={1}
            strokeLinejoin="round"
          />
        )}
        {lastCur !== undefined && projectedEnd !== null && (
          <path
            d={linePath([lastCur, { x: xOf(lastDay), y: yOf(projectedEnd) }])}
            fill="none"
            stroke={color}
            strokeWidth={1.8}
            strokeDasharray="5 4"
          />
        )}
        {curPts.length > 1 && <path d={linePath(curPts)} fill="none" stroke={color} strokeWidth={2.4} />}
      </>
    );
  }
  const hoverDots = hoveredDay === null ? [] : [
    { key: 'cur', color: paceColor(view, hoveredValue), value: hoveredValue },
    ...(previous !== null && previous !== undefined && previous.length > 0
      ? [{ key: 'prev', color: PREVIOUS_COLOR, value: cumulativeAt(previous, hoveredDay) }]
      : []),
  ];

  function handleMove(event: React.MouseEvent<SVGRectElement>) {
    const point = localPoint(event);
    if (point === null) return;
    const dayIndex = Math.min(Math.max(Math.round(((point.x - PAD_LEFT) / innerW) * lastDay), 0), totalDays - 1);
    tooltip.show(event, dayTooltip(props, dayIndex));
  }

  return (
    <div className="relative">
      <svg width={width} height={PLOT_H}>
        {/* axes */}
        <line x1={PAD_LEFT} x2={PAD_LEFT} y1={PAD_TOP} y2={baseline} stroke="var(--color-border)" strokeWidth={1} />
        <line x1={PAD_LEFT} x2={width - PAD_RIGHT} y1={baseline} y2={baseline} stroke="var(--color-border)" strokeWidth={1} />
        <text x={PAD_LEFT - 6} y={PAD_TOP + 4} textAnchor="end" fontSize={10} fill="var(--color-text-muted)">{formatDollars(yMax)}</text>
        {periodStart !== undefined && (
          <text x={PAD_LEFT} y={baseline + 16} textAnchor="start" fontSize={10} fill="var(--color-text-muted)">{dayLabel(periodStart, 0)}</text>
        )}
        <text x={width - PAD_RIGHT} y={baseline + 16} textAnchor="end" fontSize={10} fill="var(--color-text-muted)">
          {periodStart === undefined ? `day ${String(totalDays)}` : dayLabel(periodStart, totalDays - 1)}
        </text>

        {/* budget reference: the zone above it, then the line */}
        {view !== null && (
          <>
            <rect
              data-testid="burndown-over-zone"
              x={PAD_LEFT}
              y={PAD_TOP}
              width={innerW}
              height={Math.max(yOf(view.line) - PAD_TOP, 0)}
              fill={`rgb(from ${OVER_COLOR} r g b / 0.08)`}
            />
            <line x1={PAD_LEFT} x2={width - PAD_RIGHT} y1={yOf(view.line)} y2={yOf(view.line)} stroke={BUDGET_COLOR} strokeWidth={1.2} strokeDasharray="5 4" opacity={0.8} />
            {/* At the line's left end: the right one is where the projection and its range land. */}
            <text x={PAD_LEFT + 6} y={yOf(view.line) - 4} textAnchor="start" fontSize={10} fill={BUDGET_COLOR}>Budget {formatDollars(view.line)}</text>
            <clipPath id={`${clipId}-under`}>
              <rect x={0} y={yOf(view.line)} width={width} height={Math.max(PLOT_H - yOf(view.line), 0)} />
            </clipPath>
            <clipPath id={`${clipId}-over`}>
              <rect x={0} y={0} width={width} height={Math.max(yOf(view.line), 0)} />
            </clipPath>
          </>
        )}

        {/* previous period ghost */}
        {prevPts.length > 1 && (
          <path d={linePath(prevPts)} fill="none" stroke={PREVIOUS_COLOR} strokeWidth={1.6} strokeDasharray="4 4" opacity={0.7} />
        )}

        {/* this period: the projection's range, the projection, the spend so
            far. With a budget they are drawn twice, each copy clipped to its
            side of the budget line, so the part above it takes the over color. */}
        {view === null ? paceMarks(CURRENT_COLOR, RANGE, 'burndown-projection-range') : (
          <>
            <g clipPath={`url(#${clipId}-under)`}>{paceMarks(CURRENT_COLOR, RANGE, 'burndown-projection-range')}</g>
            {view.reachesOver && (
              <g data-testid="burndown-over-budget" clipPath={`url(#${clipId}-over)`}>{paceMarks(view.overColor, RANGE_OVER, undefined)}</g>
            )}
          </>
        )}
        {lastCur !== undefined && <circle cx={lastCur.x} cy={lastCur.y} r={3.2} fill={paceColor(view, curMax)} />}
        {lastCur !== undefined && projectedEnd !== null && todayIdx < lastDay && (
          <circle data-testid="burndown-projection-end" cx={xOf(lastDay)} cy={yOf(projectedEnd)} r={3} fill={paceColor(view, projectedEnd)} />
        )}

        {/* today marker */}
        {current.length > 0 && (
          <line x1={xOf(todayIdx)} x2={xOf(todayIdx)} y1={PAD_TOP} y2={baseline} stroke="var(--color-text-muted)" strokeWidth={1} strokeDasharray="2 3" opacity={0.6} />
        )}

        {/* hover crosshair */}
        {hoveredDay !== null && (
          <g pointerEvents="none">
            <line x1={xOf(hoveredDay)} x2={xOf(hoveredDay)} y1={PAD_TOP} y2={baseline} stroke="var(--color-text-secondary)" strokeWidth={1} opacity={0.6} />
            {hoverDots.map(d => (
              <circle key={d.key} cx={xOf(hoveredDay)} cy={yOf(d.value)} r={4} fill={d.color} stroke="var(--color-bg-secondary)" strokeWidth={2} />
            ))}
          </g>
        )}

        <rect
          x={PAD_LEFT}
          y={PAD_TOP}
          width={innerW}
          height={baseline - PAD_TOP}
          fill="transparent"
          data-testid="burndown-hit-area"
          onMouseMove={handleMove}
          onMouseLeave={tooltip.hide}
        />
      </svg>
      {tooltip.element}
    </div>
  );
}
