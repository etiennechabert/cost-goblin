import type { DateString, DimensionId } from '../types/branded.js';
import { asDollars, asEntityRef } from '../types/branded.js';
import type {
  DigestDayCost,
  DigestDayRange,
  DigestDimension,
  DigestMover,
  DigestMoverKind,
  DigestPeriodTotal,
  DigestResult,
  DigestUnusualSpend,
} from '../types/digest.js';
import { MAD_TO_SIGMA, median, medianAbsoluteDeviation } from '../baseline/stats.js';
import { isNewTrend, trendPercentChange } from '../query/trend-change.js';
import { addDays, daysOf, sameDayMonthsBefore } from './days.js';
import type { DigestWindow } from './window.js';
import { comparablePrevious } from './window.js';

/** One row of the digest scan: a day's cost for one value of one dimension,
 *  or (`dimension` null) for the whole workspace. A workspace-total row exists
 *  for every day that has data, which is how the digest tells a day with no
 *  cost from a day that was never synced. */
export interface DigestScanRow {
  readonly dimension: DimensionId | null;
  readonly entity: string;
  readonly date: string;
  readonly cost: number;
}

export interface DigestThresholds {
  /** How many earlier weeks the same weekday is read from. */
  readonly lookbackWeeks: number;
  /** A day is judged only against at least this many earlier days, of the
   *  same weekday and of the week before alike. */
  readonly minHistoryDays: number;
  /** How many spreads from usual a day has to be. */
  readonly sensitivity: number;
  /** The spread is never read below this share of the usual cost, so a value
   *  that costs the same every day is not unusual for moving by a percent. */
  readonly minRelativeSpread: number;
  /** A day counts when it is off by this share of a typical day's total … */
  readonly dayImpactShare: number;
  /** … and by at least this many dollars. */
  readonly minDayImpact: number;
  /** A mover counts when it moved by this share of the period's total … */
  readonly moverImpactShare: number;
  /** … by at least this many dollars … */
  readonly minMoverImpact: number;
  /** … and by this many percent of its own previous cost. */
  readonly minMoverPercent: number;
  /** A day that stood above usual by at least this share of the judged day's
   *  excess, on the same day of one of the two months before (a day either
   *  side counts), makes the judged day a recurring charge, not an unusual
   *  one. */
  readonly recurringChargeShare: number;
  /** How many findings of each kind a digest keeps. */
  readonly maxFindings: number;
}

export const DEFAULT_DIGEST_THRESHOLDS: DigestThresholds = {
  lookbackWeeks: 8,
  minHistoryDays: 4,
  sensitivity: 3.5,
  minRelativeSpread: 0.1,
  dayImpactShare: 0.01,
  minDayImpact: 5,
  moverImpactShare: 0.01,
  minMoverImpact: 10,
  minMoverPercent: 10,
  recurringChargeShare: 0.5,
  maxFindings: 50,
};

/** Days a sparkline shows before a run starts and after it ends. */
const SERIES_DAYS_BEFORE = 21;
const SERIES_DAYS_AFTER = 6;

type DaySeries = ReadonlyMap<string, number>;

export interface DigestScanIndex {
  /** The workspace's cost per day. Its keys are the days that have data. */
  readonly totals: DaySeries;
  readonly byDimension: ReadonlyMap<string, ReadonlyMap<string, DaySeries>>;
}

function addTo(series: Map<string, number>, date: string, cost: number): void {
  series.set(date, (series.get(date) ?? 0) + cost);
}

/** Rows that share a dimension, value and day are summed: account ids that
 *  resolve to one display name arrive as several rows. */
export function indexDigestScan(rows: readonly DigestScanRow[]): DigestScanIndex {
  const totals = new Map<string, number>();
  const byDimension = new Map<string, Map<string, Map<string, number>>>();
  for (const row of rows) {
    if (row.dimension === null) {
      addTo(totals, row.date, row.cost);
      continue;
    }
    let entities = byDimension.get(row.dimension);
    if (entities === undefined) {
      entities = new Map();
      byDimension.set(row.dimension, entities);
    }
    let series = entities.get(row.entity);
    if (series === undefined) {
      series = new Map();
      entities.set(row.entity, series);
    }
    addTo(series, row.date, row.cost);
  }
  return { totals, byDimension };
}

/** The dimensions worth reporting on. One whose rows all carry the same
 *  value (a single account, a single provider) only repeats the workspace
 *  total under another name. */
export function informativeDimensions(index: DigestScanIndex, dimensions: readonly DigestDimension[]): DigestDimension[] {
  return dimensions.filter((d) => (index.byDimension.get(d.id)?.size ?? 0) > 1);
}

function sumOver(series: DaySeries, days: readonly string[]): number {
  let sum = 0;
  for (const day of days) sum += series.get(day) ?? 0;
  return sum;
}

/** The smallest one-day change the digest lists: a share of a typical day's
 *  total, so the same rule fits a $50 bill and a $5M one. */
export function unusualSpendThreshold(index: DigestScanIndex, thresholds: DigestThresholds = DEFAULT_DIGEST_THRESHOLDS): number {
  const typicalDay = median([...index.totals.values()].map((v) => Math.abs(v)));
  return Math.max(thresholds.minDayImpact, thresholds.dayImpactShare * typicalDay);
}

/** The days one judged day is read against. The same for every dimension
 *  value, so they are worked out once per day. */
interface DayContext {
  readonly day: DateString;
  readonly sameWeekday: readonly string[];
  readonly weekBefore: readonly string[];
  readonly recurring: readonly string[];
}

function dayContext(day: DateString, scanStart: DateString, dataDays: DaySeries, thresholds: DigestThresholds): DayContext | null {
  const known = (d: string): boolean => d >= scanStart && dataDays.has(d);
  const sameWeekday: string[] = [];
  for (let week = 1; week <= thresholds.lookbackWeeks; week++) {
    const d = addDays(day, -7 * week);
    if (known(d)) sameWeekday.push(d);
  }
  const weekBefore: string[] = [];
  for (let back = 1; back <= 7; back++) {
    const d = addDays(day, -back);
    if (known(d)) weekBefore.push(d);
  }
  if (sameWeekday.length < thresholds.minHistoryDays || weekBefore.length < thresholds.minHistoryDays) return null;
  const recurring: string[] = [];
  for (const months of [1, 2]) {
    const sameDay = sameDayMonthsBefore(day, months);
    for (const offset of [-1, 0, 1]) {
      const d = addDays(sameDay, offset);
      if (known(d)) recurring.push(d);
    }
  }
  return { day, sameWeekday, weekBefore, recurring };
}

interface JudgedDay {
  readonly day: DateString;
  readonly actual: number;
  readonly expected: number;
}

/** Whether `series` is unusual on the context's day, and against what. */
function judgeDay(series: DaySeries, ctx: DayContext, minImpact: number, thresholds: DigestThresholds): JudgedDay | null {
  const actual = series.get(ctx.day) ?? 0;
  const weekdayCosts = ctx.sameWeekday.map((d) => series.get(d) ?? 0);
  const fromWeekday = actual - median(weekdayCosts);
  const fromWeekBefore = actual - median(ctx.weekBefore.map((d) => series.get(d) ?? 0));
  // Unusual only when it is off the same way from both: a weekly rhythm
  // matches the weekday, a level the value moved to days ago matches the
  // week before.
  if (fromWeekday === 0 || fromWeekBefore === 0 || Math.sign(fromWeekday) !== Math.sign(fromWeekBefore)) return null;
  const excess = Math.abs(fromWeekday) <= Math.abs(fromWeekBefore) ? fromWeekday : fromWeekBefore;
  if (Math.abs(excess) < minImpact) return null;
  const expected = actual - excess;
  const spread = Math.max(MAD_TO_SIGMA * medianAbsoluteDeviation(weekdayCosts), thresholds.minRelativeSpread * Math.abs(expected));
  if (Math.abs(excess) < thresholds.sensitivity * spread) return null;
  // A charge that also stood this far above usual a month or two ago is a
  // monthly bill (a support fee, a subscription), not news.
  const recurringExcess = thresholds.recurringChargeShare * excess;
  if (excess > 0 && ctx.recurring.some((d) => (series.get(d) ?? 0) - expected >= recurringExcess)) return null;
  return { day: ctx.day, actual, expected };
}

interface Run {
  readonly days: JudgedDay[];
}

function runExcess(run: Run): number {
  let excess = 0;
  for (const d of run.days) excess += d.actual - d.expected;
  return excess;
}

/** Consecutive unusual days on the same side of usual, as one run each. */
function runsOf(series: DaySeries, contexts: readonly DayContext[], minImpact: number, thresholds: DigestThresholds): Run[] {
  const runs: Run[] = [];
  let open: Run | null = null;
  let openSign = 0;
  for (const ctx of contexts) {
    const judged = judgeDay(series, ctx, minImpact, thresholds);
    if (judged === null) {
      open = null;
      continue;
    }
    const sign = Math.sign(judged.actual - judged.expected);
    const last = open?.days.at(-1);
    if (open !== null && last !== undefined && sign === openSign && addDays(last.day, 1) === judged.day) {
      open.days.push(judged);
      continue;
    }
    open = { days: [judged] };
    openSign = sign;
    runs.push(open);
  }
  return runs;
}

function seriesAround(series: DaySeries, run: Run, scanStart: DateString, judge: DigestDayRange): DigestDayCost[] {
  const first = run.days[0];
  const last = run.days.at(-1);
  if (first === undefined || last === undefined) return [];
  const from = addDays(first.day, -SERIES_DAYS_BEFORE);
  const to = addDays(last.day, SERIES_DAYS_AFTER);
  return daysOf({ start: from < scanStart ? scanStart : from, end: to > judge.end ? judge.end : to })
    .map((date) => ({ date, cost: asDollars(series.get(date) ?? 0) }));
}

export interface FindUnusualSpendInput {
  readonly index: DigestScanIndex;
  readonly dimensions: readonly DigestDimension[];
  /** The days to look for unusual spend in. */
  readonly judge: DigestDayRange;
  /** Keep only the runs with a day on or after this one. A run is cut at the
   *  first day of `judge`, so a caller whose days move forward from one call
   *  to the next (the scan after a sync) starts `judge` earlier and names
   *  its own first day here: a run that began before it then keeps its first
   *  day, which is what it is remembered by (`unusualSpendKey`). */
  readonly since?: DateString | undefined;
  /** The first day the scan read: earlier days are unknown, not free. */
  readonly scanStart: DateString;
  readonly thresholds?: DigestThresholds | undefined;
}

/** Runs of unusual days in `judge`, for every value of every dimension,
 *  largest first. A day with no workspace total (never synced) is neither
 *  judged nor used as history. */
export function findUnusualSpend(input: FindUnusualSpendInput): DigestUnusualSpend[] {
  const thresholds = input.thresholds ?? DEFAULT_DIGEST_THRESHOLDS;
  const { index, judge, since, scanStart } = input;
  const minImpact = unusualSpendThreshold(index, thresholds);
  const contexts: DayContext[] = [];
  for (const day of daysOf(judge)) {
    if (!index.totals.has(day)) continue;
    const ctx = dayContext(day, scanStart, index.totals, thresholds);
    if (ctx !== null) contexts.push(ctx);
  }
  if (contexts.length === 0) return [];

  const found: { dimension: DigestDimension; entity: string; series: DaySeries; run: Run; excess: number }[] = [];
  for (const dimension of input.dimensions) {
    for (const [entity, series] of index.byDimension.get(dimension.id) ?? []) {
      for (const run of runsOf(series, contexts, minImpact, thresholds)) {
        const last = run.days.at(-1);
        // Over before the caller's own days: judged only to find where a
        // later run starts.
        if (since !== undefined && (last === undefined || last.day < since)) continue;
        found.push({ dimension, entity, series, run, excess: runExcess(run) });
      }
    }
  }
  found.sort((a, b) => Math.abs(b.excess) - Math.abs(a.excess));

  const out: DigestUnusualSpend[] = [];
  for (const { dimension, entity, series, run, excess } of found.slice(0, thresholds.maxFindings)) {
    const first = run.days[0];
    const last = run.days.at(-1);
    if (first === undefined || last === undefined) continue;
    let actual = 0;
    for (const d of run.days) actual += d.actual;
    out.push({
      dimension,
      entity: asEntityRef(entity),
      start: first.day,
      end: last.day,
      actual: asDollars(actual),
      expected: asDollars(actual - excess),
      excess: asDollars(excess),
      series: seriesAround(series, run, scanStart, judge),
    });
  }
  return out;
}

function moverKind(current: number, previous: number, delta: number): DigestMoverKind {
  if (isNewTrend(current, previous)) return 'new';
  if (current === 0) return 'gone';
  return delta > 0 ? 'increase' : 'decrease';
}

export interface FindMoversInput {
  readonly index: DigestScanIndex;
  readonly dimensions: readonly DigestDimension[];
  readonly current: DigestDayRange;
  readonly previous: DigestDayRange;
  readonly thresholds?: DigestThresholds | undefined;
}

/** The smallest move over the period the digest lists. */
export function moverThreshold(total: number, previousTotal: number, thresholds: DigestThresholds = DEFAULT_DIGEST_THRESHOLDS): number {
  return Math.max(thresholds.minMoverImpact, thresholds.moverImpactShare * Math.max(Math.abs(total), Math.abs(previousTotal)));
}

/** The dimension values whose cost over `current` moved against `previous`,
 *  largest move first. */
export function findMovers(input: FindMoversInput): DigestMover[] {
  const thresholds = input.thresholds ?? DEFAULT_DIGEST_THRESHOLDS;
  const currentDays = daysOf(input.current);
  const previousDays = daysOf(input.previous);
  const minDelta = moverThreshold(sumOver(input.index.totals, currentDays), sumOver(input.index.totals, previousDays), thresholds);
  const movers: DigestMover[] = [];
  for (const dimension of input.dimensions) {
    for (const [entity, series] of input.index.byDimension.get(dimension.id) ?? []) {
      const current = sumOver(series, currentDays);
      const previous = sumOver(series, previousDays);
      const delta = current - previous;
      if (Math.abs(delta) < minDelta) continue;
      const kind = moverKind(current, previous, delta);
      const percentChange = trendPercentChange(current, previous);
      if ((kind === 'increase' || kind === 'decrease') && Math.abs(percentChange) < thresholds.minMoverPercent) continue;
      movers.push({
        dimension,
        entity: asEntityRef(entity),
        kind,
        current: asDollars(current),
        previous: asDollars(previous),
        delta: asDollars(delta),
        percentChange,
      });
    }
  }
  movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return movers.slice(0, thresholds.maxFindings);
}

export interface BuildDigestInput {
  readonly window: DigestWindow;
  /** The scan of `window.scan`; empty when that is null. */
  readonly rows: readonly DigestScanRow[];
  /** The dimensions the scan read. The digest reports on those with more
   *  than one value (`informativeDimensions`). */
  readonly dimensions: readonly DigestDimension[];
  readonly history: readonly DigestPeriodTotal[];
  readonly newestDay: DateString | null;
  readonly oldestDay: DateString | null;
  readonly thresholds?: DigestThresholds | undefined;
}

/** The newest day of the period that has data, or null. */
function lastDataDay(index: DigestScanIndex, window: DigestWindow): DateString | null {
  if (window.scan === null) return null;
  const days = daysOf({ start: window.period.start, end: window.scan.end });
  for (let i = days.length - 1; i >= 0; i--) {
    const day = days[i];
    if (day !== undefined && index.totals.has(day)) return day;
  }
  return null;
}

function firstDataDay(index: DigestScanIndex): string | null {
  let first: string | null = null;
  for (const day of index.totals.keys()) if (first === null || day < first) first = day;
  return first;
}

/** Assemble a period's digest from its scan. */
export function buildDigest(input: BuildDigestInput): DigestResult {
  const { window, history, newestDay, oldestDay } = input;
  const thresholds = input.thresholds ?? DEFAULT_DIGEST_THRESHOLDS;
  const index = indexDigestScan(input.rows);
  const dimensions = informativeDimensions(index, input.dimensions);
  const comparedThrough = lastDataDay(index, window);
  const base = { granularity: window.granularity, period: window.period, dimensions, history, newestDay, oldestDay };
  if (comparedThrough === null || window.scan === null) {
    return {
      ...base,
      comparedThrough: null,
      previous: null,
      total: asDollars(0),
      previousTotal: null,
      unusual: [],
      movers: [],
      thresholds: { unusual: asDollars(thresholds.minDayImpact), mover: asDollars(thresholds.minMoverImpact) },
    };
  }

  const current: DigestDayRange = { start: window.period.start, end: comparedThrough };
  const total = sumOver(index.totals, daysOf(current));
  const candidate = comparablePrevious(window, comparedThrough);
  const first = firstDataDay(index);
  // A previous window the data only partly covers would read as a jump, and
  // one with no day of data (a month that was never synced, between two that
  // were) as everything being new.
  const covered = first !== null && first <= candidate.start && daysOf(candidate).some((day) => index.totals.has(day));
  const previous = covered ? candidate : null;
  const previousTotal = previous === null ? null : sumOver(index.totals, daysOf(previous));

  return {
    ...base,
    comparedThrough,
    previous,
    total: asDollars(total),
    previousTotal: previousTotal === null ? null : asDollars(previousTotal),
    unusual: findUnusualSpend({ index, dimensions, judge: current, scanStart: window.scan.start, thresholds }),
    movers: previous === null ? [] : findMovers({ index, dimensions, current, previous, thresholds }),
    thresholds: {
      unusual: asDollars(unusualSpendThreshold(index, thresholds)),
      mover: asDollars(moverThreshold(total, previousTotal ?? 0, thresholds)),
    },
  };
}
