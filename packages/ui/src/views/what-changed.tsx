import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type {
  DateString,
  DigestDayCost,
  DigestDimension,
  DigestGranularity,
  DigestMover,
  DigestPeriodTotal,
  DigestResult,
  DigestStatus,
  DigestUnusualSpend,
  RollupStatus,
} from '@costgoblin/core/browser';
import { digestWindow, formatPeriodLabel, periodEnd, periodStart, shiftPeriodStart, trendPercentChange } from '@costgoblin/core/browser';
import { useCostApi } from '../hooks/use-cost-api.js';
import { useLagDays } from '../hooks/use-lag-days.js';
import { useQuery } from '../hooks/use-query.js';
import { daysAgo } from '../lib/dates.js';
import { EMPTY_VALUE_LABEL } from '../lib/dimensions.js';
import { rollupGate } from '../lib/rollup-gate.js';
import { CoinRainLoader } from '../components/coin-rain-loader.js';
import { RollupBuildingOverlay } from '../components/rollup-building-overlay.js';
import { formatDollars, formatPercent, signedDollars } from '../components/format.js';

/** The period a digest opens on: a week or a month, and any day of it (null
 *  for the newest one with settled data). */
export interface DigestTarget {
  readonly granularity: DigestGranularity;
  readonly day: DateString | null;
}

interface WhatChangedProps {
  /** Where to open: the period a clicked notification named. Give the view a
   *  new `key` with it to move an open page there. */
  readonly target?: DigestTarget | undefined;
  readonly onEntityClick?: ((entity: string, dimension: string) => void) | undefined;
  /** The digest reads nine weeks before its period, and the strip's twelve
   *  periods: while the rollup for those months is being built, the view
   *  waits rather than scan raw. */
  readonly rollupStatus?: RollupStatus | undefined;
}

type Direction = 'all' | 'increases' | 'decreases';

const DIRECTIONS: readonly { readonly value: Direction; readonly label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'increases', label: 'Increases' },
  { value: 'decreases', label: 'Decreases' },
];

const GRANULARITIES: readonly { readonly value: DigestGranularity; readonly label: string }[] = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
];

const DAY_FORMAT = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const SHORT_DAY_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function formatDay(day: string): string {
  return DAY_FORMAT.format(new Date(`${day}T00:00:00Z`));
}

function formatShortDay(day: string): string {
  return SHORT_DAY_FORMAT.format(new Date(`${day}T00:00:00Z`));
}

function formatDays(start: string, end: string): string {
  return start === end ? formatDay(start) : `${formatDay(start)} to ${formatDay(end)}`;
}

function entityLabel(entity: string): string {
  return entity === '' ? EMPTY_VALUE_LABEL : entity;
}

function periodNoun(granularity: DigestGranularity): string {
  return granularity === 'weekly' ? 'week' : 'month';
}

function segmentClass(active: boolean): string {
  return [
    'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
    active ? 'bg-accent text-bg-primary shadow-sm' : 'text-text-secondary hover:text-text-primary',
  ].join(' ');
}

function changeClass(amount: number): string {
  return amount > 0 ? 'text-negative' : 'text-positive';
}

function matchesDirection(amount: number, direction: Direction): boolean {
  if (direction === 'increases') return amount > 0;
  if (direction === 'decreases') return amount < 0;
  return true;
}

const SPARK_WIDTH = 120;
const SPARK_HEIGHT = 28;

/** Daily cost around a run of unusual days, the run's own days marked. */
function Sparkline({ series, start, end }: Readonly<{ series: readonly DigestDayCost[]; start: string; end: string }>) {
  if (series.length < 2) return null;
  const costs = series.map((p) => p.cost);
  const min = Math.min(0, ...costs);
  const span = Math.max(Math.max(...costs) - min, 1e-9);
  const x = (i: number): number => (i / (series.length - 1)) * (SPARK_WIDTH - 4) + 2;
  const y = (cost: number): number => SPARK_HEIGHT - 3 - ((cost - min) / span) * (SPARK_HEIGHT - 6);
  const points = series.map((p, i) => `${x(i).toFixed(1)},${y(p.cost).toFixed(1)}`).join(' ');
  return (
    <svg width={SPARK_WIDTH} height={SPARK_HEIGHT} role="img" aria-label={`Daily cost from ${formatShortDay(series[0]?.date ?? start)} to ${formatShortDay(series.at(-1)?.date ?? end)}`} className="shrink-0">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.25} className="text-text-muted" />
      {series.map((p, i) => (p.date >= start && p.date <= end
        ? <circle key={p.date} cx={x(i)} cy={y(p.cost)} r={2.25} className="fill-accent" />
        : null))}
    </svg>
  );
}

function EntityButton({ dimension, entity, onClick }: Readonly<{ dimension: DigestDimension; entity: string; onClick: ((entity: string, dimension: string) => void) | undefined }>) {
  const label = entityLabel(entity);
  // The value with no name has no detail page to open.
  if (onClick === undefined || entity === '') return <span className="font-medium text-text-primary">{label}</span>;
  return (
    <button
      type="button"
      className="text-left font-medium text-accent hover:text-accent-hover hover:underline"
      onClick={() => { onClick(entity, dimension.id); }}
    >
      {label}
    </button>
  );
}

function UnusualRow({ finding, onEntityClick }: Readonly<{ finding: DigestUnusualSpend; onEntityClick: WhatChangedProps['onEntityClick'] }>) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-xs text-text-muted">{finding.dimension.label}</div>
        <EntityButton dimension={finding.dimension} entity={finding.entity} onClick={onEntityClick} />
      </div>
      <Sparkline series={finding.series} start={finding.start} end={finding.end} />
      <div className="w-44 text-right text-sm tabular-nums">
        <div className="text-text-primary">{formatDollars(finding.actual)}</div>
        <div className="text-xs text-text-muted">usually about {formatDollars(finding.expected)}</div>
      </div>
      <div className={`w-24 text-right text-sm font-medium tabular-nums ${changeClass(finding.excess)}`}>
        {signedDollars(finding.excess)}
      </div>
    </li>
  );
}

interface DayGroup {
  readonly key: string;
  readonly start: string;
  readonly end: string;
  readonly findings: DigestUnusualSpend[];
}

/** Findings that cover the same days, together: one event usually shows
 *  under several dimensions (a service, its account, its region). */
function groupByDays(findings: readonly DigestUnusualSpend[]): DayGroup[] {
  const groups = new Map<string, DayGroup>();
  // `findings` is largest first, so groups and their rows come out that way.
  for (const finding of findings) {
    const key = `${finding.start}|${finding.end}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { key, start: finding.start, end: finding.end, findings: [finding] });
    else group.findings.push(finding);
  }
  return [...groups.values()];
}

function moverChange(mover: DigestMover): string {
  if (mover.kind === 'new') return 'New';
  if (mover.kind === 'gone') return 'Gone';
  return formatPercent(mover.percentChange);
}

function MoverRow({ mover, onEntityClick }: Readonly<{ mover: DigestMover; onEntityClick: WhatChangedProps['onEntityClick'] }>) {
  return (
    <tr className="border-b border-border-subtle last:border-b-0">
      <td className="px-4 py-3">
        <div className="text-xs text-text-muted">{mover.dimension.label}</div>
        <EntityButton dimension={mover.dimension} entity={mover.entity} onClick={onEntityClick} />
      </td>
      <td className="px-4 py-3 text-right tabular-nums text-text-primary">{formatDollars(mover.current)}</td>
      <td className="px-4 py-3 text-right tabular-nums text-text-secondary">{formatDollars(mover.previous)}</td>
      <td className={`px-4 py-3 text-right font-medium tabular-nums ${changeClass(mover.delta)}`}>{signedDollars(mover.delta)}</td>
      <td className={`px-4 py-3 text-right font-medium tabular-nums ${changeClass(mover.delta)}`}>{moverChange(mover)}</td>
    </tr>
  );
}

/** The bar of one period, as heights in percent of the strip's tallest. A
 *  period still running is drawn in two parts: its spend so far, solid, and
 *  under a dashed outline what the days left add at its run rate. The solid
 *  part is never under 4%, and the two together never over 100%. */
function stripBar(period: DigestPeriodTotal, max: number): { actual: number; rest: number } {
  const actual = Math.abs(period.total);
  const rest = period.forecast === null ? 0 : Math.max(0, Math.abs(period.forecast) - actual);
  const actualHeight = Math.max(4, (actual / max) * 100);
  return { actual: actualHeight, rest: Math.min((rest / max) * 100, Math.max(0, 100 - actualHeight)) };
}

function stripLabel(period: DigestPeriodTotal): string {
  return period.forecast === null
    ? `${period.label}: ${formatDollars(period.total)}`
    : `${period.label}: ${formatDollars(period.total)} so far, on track for about ${formatDollars(period.forecast)}`;
}

/** One bar per recent period: how the total moved, and a way to jump. */
function PeriodStrip({ history, selected, noun, onSelect }: Readonly<{ history: readonly DigestPeriodTotal[]; selected: string; noun: string; onSelect: (day: DateString) => void }>) {
  const max = Math.max(1e-9, ...history.map((p) => Math.max(Math.abs(p.total), Math.abs(p.forecast ?? 0))));
  // The legend explains the dashed part, so it shows only when one is drawn:
  // a forecast at or under the spend so far (no spend in the last days) has none.
  const dashed = history.some((p) => stripBar(p, max).rest > 0);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-end gap-1.5" aria-label="Recent periods">
        {history.map((period) => {
          const active = period.start === selected;
          const bar = stripBar(period, max);
          return (
            <button
              key={period.start}
              type="button"
              aria-pressed={active}
              aria-label={stripLabel(period)}
              title={stripLabel(period)}
              onClick={() => { onSelect(period.start); }}
              className="group flex min-w-0 flex-1 flex-col items-stretch gap-1 rounded-md px-0.5 pb-1 pt-1.5"
            >
              <span className="flex h-12 flex-col justify-end">
                {bar.rest > 0 && (
                  <span
                    data-testid="forecast-rest"
                    className={`w-full rounded-t-sm border border-b-0 border-dashed ${active ? 'border-accent bg-accent/15' : 'border-text-muted group-hover:border-text-secondary'}`}
                    style={{ height: `${String(bar.rest)}%` }}
                  />
                )}
                <span
                  className={`w-full ${bar.rest > 0 ? 'rounded-b-sm' : 'rounded-sm'} ${active ? 'bg-accent' : 'bg-bg-tertiary group-hover:bg-text-muted'}`}
                  style={{ height: `${String(bar.actual)}%` }}
                />
              </span>
              <span className={`truncate text-center text-[11px] ${active ? 'font-medium text-text-primary' : 'text-text-muted'}`}>
                {period.label.split(' ')[0]}
              </span>
            </button>
          );
        })}
      </div>
      {dashed && (
        <p className="text-right text-[11px] text-text-muted">
          Dashed: what the rest of the running {noun} adds at its recent daily rate.
        </p>
      )}
    </div>
  );
}

function DimensionChips({ dimensions, selected, onSelect }: Readonly<{ dimensions: readonly DigestDimension[]; selected: string | null; onSelect: (id: string | null) => void }>) {
  if (dimensions.length < 2) return null;
  const chip = (id: string | null, label: string) => (
    <button
      key={id ?? ''}
      type="button"
      aria-pressed={selected === id}
      onClick={() => { onSelect(id); }}
      className={[
        'rounded-full border px-2.5 py-1 text-xs transition-colors',
        selected === id ? 'border-accent bg-accent/15 text-text-primary' : 'border-border text-text-secondary hover:text-text-primary',
      ].join(' ')}
    >
      {label}
    </button>
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Dimension">
      {chip(null, 'All dimensions')}
      {dimensions.map((d) => chip(d.id, d.label))}
    </div>
  );
}

function Summary({ digest }: Readonly<{ digest: DigestResult }>) {
  const noun = periodNoun(digest.granularity);
  if (digest.comparedThrough === null) {
    return (
      <div className="rounded-xl border border-border bg-bg-secondary/50 p-8 text-center text-sm text-text-secondary">
        No settled data for this {noun} yet.
      </div>
    );
  }
  const running = digest.comparedThrough < digest.period.end;
  // The strip's forecast for this period, when it is the one still running.
  const forecast = digest.history.find((p) => p.start === digest.period.start)?.forecast ?? null;
  const delta = digest.previousTotal === null ? null : digest.total - digest.previousTotal;
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <span className="text-3xl font-semibold tabular-nums text-text-primary">{formatDollars(digest.total)}</span>
      {delta !== null && digest.previous !== null && digest.previousTotal !== null && (
        <span className={`text-sm font-medium tabular-nums ${changeClass(delta)}`}>
          {signedDollars(delta)} ({formatPercent(trendPercentChange(digest.total, digest.previousTotal))})
          <span className="font-normal text-text-secondary"> vs {formatShortDay(digest.previous.start)} to {formatShortDay(digest.previous.end)}</span>
        </span>
      )}
      {delta === null && <span className="text-sm text-text-secondary">No earlier data to compare with.</span>}
      {running && (
        <span className="text-sm text-text-muted">
          Through {formatDay(digest.comparedThrough)}: this {noun} is still running
          {forecast === null ? '.' : `, on track for about ${formatDollars(forecast)}.`}
        </span>
      )}
    </div>
  );
}

/** How many movers the table shows before "Show all". */
const MOVERS_SHOWN = 10;

function sectionTitle(title: string, count: number): string {
  return `${title} (${String(count)})`;
}

function DigestBody({ digest, onEntityClick }: Readonly<{ digest: DigestResult; onEntityClick: WhatChangedProps['onEntityClick'] }>) {
  const [direction, setDirection] = useState<Direction>('all');
  const [dimensionId, setDimensionId] = useState<string | null>(null);
  const [allMovers, setAllMovers] = useState(false);
  // A dimension the next period's digest doesn't report on shows everything.
  const activeDimension = digest.dimensions.some((d) => d.id === dimensionId) ? dimensionId : null;
  const noun = periodNoun(digest.granularity);

  const unusual = useMemo(
    () => digest.unusual.filter((f) => matchesDirection(f.excess, direction) && (activeDimension === null || f.dimension.id === activeDimension)),
    [digest.unusual, direction, activeDimension],
  );
  const movers = useMemo(
    () => digest.movers.filter((m) => matchesDirection(m.delta, direction) && (activeDimension === null || m.dimension.id === activeDimension)),
    [digest.movers, direction, activeDimension],
  );
  const groups = useMemo(() => groupByDays(unusual), [unusual]);
  const shownMovers = allMovers ? movers : movers.slice(0, MOVERS_SHOWN);

  if (digest.comparedThrough === null) return null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1 rounded-lg border border-border bg-bg-tertiary/30 p-1" aria-label="Direction">
          {DIRECTIONS.map((option) => (
            <button key={option.value} type="button" aria-pressed={direction === option.value} onClick={() => { setDirection(option.value); }} className={segmentClass(direction === option.value)}>
              {option.label}
            </button>
          ))}
        </div>
        <DimensionChips dimensions={digest.dimensions} selected={activeDimension} onSelect={setDimensionId} />
      </div>

      <section aria-labelledby="digest-unusual" className="flex flex-col gap-3">
        <div>
          <h2 id="digest-unusual" className="text-base font-semibold text-text-primary">{sectionTitle('Unusual days', unusual.length)}</h2>
          <p className="text-sm text-text-secondary">
            Days far from both the same weekday in the weeks before and the seven days before, by {formatDollars(digest.thresholds.unusual)} or more.
          </p>
        </div>
        {groups.length === 0 ? (
          <div className="rounded-xl border border-border bg-bg-secondary/50 p-8 text-center text-sm text-text-secondary">
            Nothing unusual this {noun}.
          </div>
        ) : groups.map((group) => (
          <div key={group.key} className="overflow-hidden rounded-xl border border-border bg-bg-secondary/50">
            <h3 className="border-b border-border px-4 py-2 text-sm font-medium text-text-secondary">{formatDays(group.start, group.end)}</h3>
            <ul className="divide-y divide-border-subtle">
              {group.findings.map((finding) => (
                <UnusualRow key={`${finding.dimension.id}|${finding.entity}`} finding={finding} onEntityClick={onEntityClick} />
              ))}
            </ul>
          </div>
        ))}
      </section>

      <section aria-labelledby="digest-movers" className="flex flex-col gap-3">
        <div>
          <h2 id="digest-movers" className="text-base font-semibold text-text-primary">{sectionTitle('Biggest movers', movers.length)}</h2>
          <p className="text-sm text-text-secondary">
            {digest.previous === null
              ? `There is no earlier ${noun} of data to compare this one with.`
              : `Against ${formatShortDay(digest.previous.start)} to ${formatShortDay(digest.previous.end)}, by ${formatDollars(digest.thresholds.mover)} or more.`}
          </p>
        </div>
        {digest.previous !== null && movers.length === 0 && (
          <div className="rounded-xl border border-border bg-bg-secondary/50 p-8 text-center text-sm text-text-secondary">
            Nothing moved that much this {noun}.
          </div>
        )}
        {movers.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-border bg-bg-secondary/50">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-text-secondary">
                  <th className="px-4 pb-3 pt-4 font-medium">Value</th>
                  <th className="px-4 pb-3 pt-4 text-right font-medium">This {noun}</th>
                  <th className="px-4 pb-3 pt-4 text-right font-medium">Previous</th>
                  <th className="px-4 pb-3 pt-4 text-right font-medium">Delta</th>
                  <th className="px-4 pb-3 pt-4 text-right font-medium">Change</th>
                </tr>
              </thead>
              <tbody>
                {shownMovers.map((mover) => (
                  <MoverRow key={`${mover.dimension.id}|${mover.entity}`} mover={mover} onEntityClick={onEntityClick} />
                ))}
              </tbody>
            </table>
            {movers.length > MOVERS_SHOWN && (
              <button
                type="button"
                aria-expanded={allMovers}
                onClick={() => { setAllMovers((all) => !all); }}
                className="w-full border-t border-border px-4 py-2 text-left text-sm text-text-secondary hover:text-text-primary"
              >
                {allMovers ? `Show the ${String(MOVERS_SHOWN)} biggest` : `Show all ${String(movers.length)}`}
              </button>
            )}
          </div>
        )}
      </section>
    </>
  );
}

/** The toggle for the desktop notification a sync's scan shows. Opening the
 *  page also tells the main process that what it found has been seen. */
function NotificationToggle() {
  const api = useCostApi();
  const [status, setStatus] = useState<DigestStatus | null>(null);

  useEffect(() => {
    let live = true;
    const apply = (next: DigestStatus): void => { if (live) setStatus(next); };
    api.markDigestSeen().then(apply).catch(() => undefined);
    const unsubscribe = api.subscribeDigest((event) => { if (event.type === 'status') apply(event.status); });
    return () => { live = false; unsubscribe(); };
  }, [api]);

  if (status === null) return null;
  return (
    <label className="flex items-center gap-2 text-sm text-text-secondary">
      <input
        type="checkbox"
        checked={status.notificationsEnabled}
        onChange={(e) => { api.setDigestNotifications(e.target.checked).then(setStatus).catch(() => undefined); }}
        className="accent-accent h-4 w-4 rounded"
      />
      <span>Notify me when a sync finds unusual spend</span>
    </label>
  );
}

export function WhatChanged({ target, onEntityClick, rollupStatus }: WhatChangedProps = {}) {
  const api = useCostApi();
  const lagDays = useLagDays();
  const [granularity, setGranularity] = useState<DigestGranularity>(target?.granularity ?? 'weekly');
  const [day, setDay] = useState<DateString | null>(target?.day ?? null);

  // The last digest loaded keeps the arrows and the strip in place while the
  // next period's loads, and says where the data ends.
  const [loaded, setLoaded] = useState<DigestResult | null>(null);

  // The period is known before the digest is: the newest settled day is the
  // freshness cutoff, as the main process computes it. Once a digest has
  // loaded, its own newest day: the data ends before the cutoff when the
  // last sync is old, and "Latest" and the gate below are about that period.
  const newestDay = loaded?.newestDay ?? daysAgo(lagDays);
  const requestedStart = periodStart(day ?? newestDay, granularity);

  const gate = useMemo(
    () => {
      if (rollupStatus === undefined) return { blocked: false, selectedMonths: [], pendingMonths: [] };
      // Both of the main process's reads: the scan (nine weeks before the
      // period) and the strip's totals, which start further back and end
      // with the scan or after it.
      const { scan, history } = digestWindow(granularity, requestedStart, newestDay);
      return rollupGate(rollupStatus, {
        start: scan !== null && scan.start < history.start ? scan.start : history.start,
        end: history.end,
      });
    },
    [rollupStatus, requestedStart, granularity, newestDay],
  );

  // Stepping to another period drops the scan still running for the last
  // one, like a date change on the other pages: without a rollup each is a
  // pass over the raw files.
  const firstPeriodRef = useRef(true);
  useEffect(() => {
    if (firstPeriodRef.current) {
      firstPeriodRef.current = false;
      return;
    }
    api.cancelPendingQueries().catch(() => undefined);
  }, [granularity, day, api]);

  const query = useQuery<DigestResult | null>(
    () => gate.blocked
      ? Promise.resolve(null)
      : api.getDigest({ granularity, day: day ?? undefined, origin: 'what-changed' }),
    [api, granularity, day, gate.blocked],
  );
  const digest = query.status === 'success' ? query.data : null;

  if (digest !== null && digest !== loaded) setLoaded(digest);
  const shown = loaded?.granularity === granularity ? loaded : null;

  // "Latest" is whatever period the main process opened on: its clock, not
  // this window's, decides.
  const start = day === null && digest !== null ? digest.period.start : requestedStart;
  const end = periodEnd(start, granularity);

  // A day the digest's own bounds put out of reach is not offered.
  const oldest = shown?.oldestDay ?? null;
  const newest = shown?.newestDay ?? newestDay;
  const canGoBack = oldest !== null && start > oldest;
  const canGoForward = end < newest;
  const noun = periodNoun(granularity);

  function changeGranularity(next: DigestGranularity): void {
    if (next === granularity) return;
    // Stay on the days in view: the month of the week shown, or the newest
    // week of the month shown that has data. The digest's newest day, not
    // this window's guess: the data can end before the freshness cutoff.
    if (day !== null) {
      const lastDayInView = end < newest ? end : newest;
      setDay(next === 'monthly' ? start : lastDayInView);
    }
    setGranularity(next);
  }

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-base font-medium text-text-secondary">Digest</p>
          <p className="text-sm text-text-muted">Unusual days and the biggest moves, {noun} by {noun}.</p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-border bg-bg-tertiary/30 p-1" aria-label="Period length">
          {GRANULARITIES.map((option) => (
            <button key={option.value} type="button" aria-pressed={granularity === option.value} onClick={() => { changeGranularity(option.value); }} className={segmentClass(granularity === option.value)}>
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-border bg-bg-secondary/50 p-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label={`Previous ${noun}`}
            disabled={!canGoBack}
            onClick={() => { setDay(shiftPeriodStart(start, granularity, -1)); }}
            className="rounded-md p-1.5 text-text-secondary hover:bg-bg-tertiary hover:text-text-primary disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronLeft size={18} />
          </button>
          <div className="min-w-0 flex-1 text-center">
            <h1 className="text-lg font-semibold text-text-primary">{formatPeriodLabel(start, granularity)}</h1>
            <p className="text-xs text-text-muted">{formatShortDay(start)} to {formatShortDay(end)}</p>
          </div>
          <button
            type="button"
            aria-label={`Next ${noun}`}
            disabled={!canGoForward}
            onClick={() => { setDay(shiftPeriodStart(start, granularity, 1)); }}
            className="rounded-md p-1.5 text-text-secondary hover:bg-bg-tertiary hover:text-text-primary disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronRight size={18} />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={() => { setDay(null); }}
            className="rounded-md border border-border px-2.5 py-1 text-xs text-text-secondary hover:bg-bg-tertiary hover:text-text-primary disabled:pointer-events-none disabled:opacity-40"
          >
            Latest
          </button>
        </div>
        {shown !== null && shown.history.length > 1 && (
          <PeriodStrip history={shown.history} selected={start} noun={noun} onSelect={setDay} />
        )}
      </div>

      {gate.blocked && rollupStatus !== undefined && (
        <RollupBuildingOverlay status={rollupStatus} pendingMonths={gate.pendingMonths} />
      )}
      {!gate.blocked && (query.status === 'loading' || query.status === 'idle') && (
        <CoinRainLoader height={360} count={10} />
      )}
      {query.status === 'error' && (
        <div className="break-words rounded-lg border border-negative bg-negative-muted px-4 py-3 text-sm text-negative">
          {query.error.message}
        </div>
      )}
      {digest !== null && digest.newestDay === null && (
        <div className="rounded-xl border border-border bg-bg-secondary/50 p-12 text-center text-text-secondary">
          No billing data yet. Sync some to see what changed.
        </div>
      )}
      {digest !== null && digest.newestDay !== null && (
        <>
          <Summary digest={digest} />
          <DigestBody digest={digest} onEntityClick={onEntityClick} />
        </>
      )}

      <NotificationToggle />
    </div>
  );
}
