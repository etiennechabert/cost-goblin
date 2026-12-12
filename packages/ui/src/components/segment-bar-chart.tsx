import { memo, useState } from 'react';
import type { Granularity } from '@costgoblin/core/browser';
import { formatBucketKey } from '../lib/drag-select.js';
import { formatDollars, formatShare } from './format.js';

/** One series of a SegmentBarChart: a fixed part of every bar, in a color the
 *  host picks for what the part means (stacked bottom-up in the order given).
 *  The dashboards' StackedBarChart colors a series by its name instead, which
 *  fits a breakdown by entity and not parts with a meaning of their own. */
export interface SegmentSeries {
  readonly key: string;
  readonly label: string;
  /** Any CSS color. */
  readonly color: string;
}

export interface SegmentBar {
  /** The bucket's first day (YYYY-MM-DD), or for a bar of one hour the hour
   *  (YYYY-MM-DD HH:00). Bars are told apart by it. */
  readonly date: string;
  readonly values: Readonly<Record<string, number>>;
  /** A line under the bar's tooltip rows: a rate the parts make. */
  readonly note?: string | undefined;
}

interface SegmentBarChartProps {
  readonly title: string;
  readonly series: readonly SegmentSeries[];
  readonly bars: readonly SegmentBar[];
  readonly granularity?: Granularity | undefined;
  readonly height?: number | undefined;
  /** What the tooltip calls the sum of a bar's parts. Default: Total. */
  readonly totalLabel?: string | undefined;
}

const TICKS = [1, 0.75, 0.5, 0.25, 0] as const;

function barGap(count: number): string {
  if (count > 200) return '0';
  return count > 100 ? '1px' : '2px';
}

/** A bar's height: its parts above zero. A part a correction took below zero
 *  is not drawn (the bars have no axis under $0); the tooltip still lists it. */
function barTotal(bar: SegmentBar, series: readonly SegmentSeries[]): number {
  return series.reduce((sum, s) => sum + Math.max(0, bar.values[s.key] ?? 0), 0);
}

interface ColumnProps {
  readonly bar: SegmentBar;
  readonly series: readonly SegmentSeries[];
  readonly max: number;
  readonly hovered: boolean;
  readonly onHover: (date: string) => void;
}

function Column({ bar, series, max, hovered, onHover }: ColumnProps) {
  const total = barTotal(bar, series);
  const barPct = max > 0 ? (total / max) * 100 : 0;
  return (
    <div
      className={`flex h-full min-w-0 flex-1 flex-col justify-end ${hovered ? 'bg-bg-tertiary/60' : ''}`}
      onMouseEnter={() => { onHover(bar.date); }}
    >
      <div
        className="flex w-full flex-col-reverse overflow-hidden rounded-t-sm"
        style={{ height: `${String(barPct)}%`, minHeight: barPct > 0 ? '2px' : '0' }}
      >
        {series.map((s) => {
          const value = Math.max(0, bar.values[s.key] ?? 0);
          if (value <= 0 || total <= 0) return null;
          return <div key={s.key} style={{ height: `${String((value / total) * 100)}%`, backgroundColor: s.color }} />;
        })}
      </div>
    </div>
  );
}

const MemoColumn = memo(Column);

/** A part's share of its bar as drawn (`barTotal`), for the tooltip: the
 *  shares of a bar add up to 100%. None for a bar with nothing above zero, or
 *  for a part a correction took below zero, which is no part of the bar. */
function partShare(value: number, drawn: number): string {
  return drawn > 0 && value >= 0 ? formatShare(value / drawn) : '';
}

/** Bars over time, each split into the same few parts. The legend names the
 *  parts; pointing at a bar gives its total, then each part with its share of
 *  that total. */
export function SegmentBarChart({ title, series, bars, granularity, height = 220, totalLabel = 'Total' }: Readonly<SegmentBarChartProps>) {
  const [hovered, setHovered] = useState<string | null>(null);
  const max = bars.reduce((m, bar) => Math.max(m, barTotal(bar, series)), 0);
  const hoveredIdx = hovered === null ? -1 : bars.findIndex(b => b.date === hovered);
  const hoveredBar = hoveredIdx < 0 ? undefined : bars[hoveredIdx];
  // The parts as they are, one below zero included: what the bar adds up to.
  const hoveredTotal = hoveredBar === undefined ? 0 : series.reduce((sum, s) => sum + (hoveredBar.values[s.key] ?? 0), 0);
  const hoveredDrawn = hoveredBar === undefined ? 0 : barTotal(hoveredBar, series);
  const first = bars[0];
  const last = bars.at(-1);

  return (
    <section aria-label={title} className="flex flex-col rounded-xl border border-border bg-bg-secondary/50 px-5 py-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 className="text-sm font-medium text-text-secondary">{title}</h3>
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {series.map(s => (
            <li key={s.key} className="flex items-center gap-1.5 text-[11px] text-text-secondary">
              <span aria-hidden="true" className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: s.color }} />
              {s.label}
            </li>
          ))}
        </ul>
      </div>

      {bars.length === 0 ? (
        <p className="py-10 text-center text-xs text-text-muted">Nothing in this period.</p>
      ) : (
        <div
          className="relative pb-5"
          style={{ height: `${String(height)}px` }}
          onMouseLeave={() => { setHovered(null); }}
        >
          <div aria-hidden="true" className="absolute bottom-5 left-0 top-0 w-10">
            {TICKS.map(pct => (
              <span
                key={pct}
                className="absolute right-0 text-[10px] tabular-nums text-text-muted"
                style={{ top: `${String((1 - pct) * 100)}%`, transform: 'translateY(-50%)' }}
              >
                {formatDollars(max * pct)}
              </span>
            ))}
          </div>
          <div aria-hidden="true" className="absolute bottom-5 left-12 right-0 top-0">
            {TICKS.map(pct => (
              <div key={pct} className="absolute left-0 right-0 border-b border-border-subtle/50" style={{ top: `${String((1 - pct) * 100)}%` }} />
            ))}
          </div>

          <div
            className="absolute bottom-5 left-12 right-0 top-0 flex items-end"
            // A year of daily bars has under two pixels each: a gap would
            // leave more background than bar.
            style={{ gap: barGap(bars.length) }}
          >
            {bars.map(bar => (
              <MemoColumn key={bar.date} bar={bar} series={series} max={max} hovered={bar.date === hovered} onHover={setHovered} />
            ))}
          </div>

          {first !== undefined && last !== undefined && (
            <div aria-hidden="true" className="absolute bottom-0 left-12 right-0 flex justify-between text-[10px] tabular-nums text-text-muted">
              <span>{formatBucketKey(first.date, granularity)}</span>
              {last.date !== first.date && <span>{formatBucketKey(last.date, granularity)}</span>}
            </div>
          )}

          {hoveredBar !== undefined && (
            // <output> is an implicit status live region: the bar pointed at.
            <output
              className={`pointer-events-none absolute top-0 z-20 min-w-[220px] rounded-lg border border-border bg-bg-secondary/95 px-3 py-2 text-[11px] shadow-lg ${hoveredIdx < bars.length / 2 ? 'right-0' : 'left-12'}`}
            >
              <p className="mb-1.5 border-b border-border-subtle pb-1.5 text-xs font-semibold text-text-primary">
                {/* With its weekday: usage that follows the week shows by the day's name. */}
                {formatBucketKey(hoveredBar.date, granularity, true)}
              </p>
              {/* The whole first, then how it splits. The share column keeps
                  its width when empty, so the amounts stay in line. */}
              <p className="flex items-center gap-2 py-0.5 font-medium text-text-primary">
                <span className="flex-1">{totalLabel}</span>
                <span className="tabular-nums">{formatDollars(hoveredTotal)}</span>
                <span className="w-12 shrink-0" />
              </p>
              {series.map((s) => {
                const value = hoveredBar.values[s.key] ?? 0;
                return (
                  <p key={s.key} className="flex items-center gap-2 py-0.5 text-text-secondary">
                    <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: s.color }} />
                    <span className="flex-1">{s.label}</span>
                    <span className="tabular-nums text-text-primary">{formatDollars(value)}</span>
                    <span className="w-12 shrink-0 text-right tabular-nums text-text-muted">{partShare(value, hoveredDrawn)}</span>
                  </p>
                );
              })}
              {hoveredBar.note !== undefined && (
                <p className="mt-1.5 border-t border-border-subtle pt-1.5 font-medium text-text-primary">{hoveredBar.note}</p>
              )}
            </output>
          )}
        </div>
      )}
    </section>
  );
}
