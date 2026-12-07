import {
  addDays,
  asDateString,
  asDimensionId,
  asDollars,
  buildDigest,
  buildDigestScanQuery,
  DEFAULT_DIGEST_THRESHOLDS,
  DIGEST_LOOKBACK_DAYS,
  digestScanColumn,
  digestWindow,
  findUnusualSpend,
  formatPeriodLabel,
  freshnessCutoff,
  indexDigestScan,
  informativeDimensions,
  isQueryCancelled,
  logger,
  MAX_DIGEST_SCAN_DIMENSIONS,
  parseJsonObject,
  periodEnd,
  periodStart,
  periodStartsInRange,
  periodDaysKnown,
  readTierLastSync,
  RESOURCE_ROLLUP_KEY_COLUMNS,
  tagDimColumn,
  unannouncedIncreases,
  unusualSpendKey,
  workspaceCurrencyOf,
} from '@costgoblin/core';
import type {
  Clock,
  CostScopeConfig,
  DateString,
  DigestDayRange,
  DigestDimension,
  DigestGranularity,
  DigestParams,
  DigestPeriodTotal,
  DigestResult,
  DigestScanRow,
  DigestStatus,
  DigestThresholds,
  DigestUnusualSpend,
  DimensionsConfig,
  ProviderSourceSpec,
  QueryContextOptions,
  WorkspaceCurrency,
} from '@costgoblin/core';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { RawRow } from './duckdb-client.js';
import type { RollupStore } from './rollup-store.js';
import { isEnoent } from './fs-errors.js';
import { updatePrefsFile } from './handlers/prefs-file.js';
import { columnForDimension, providersEmptyForRange, resolveEntityName, resolveRollupSource, toNum, toStr } from './handlers/query-utils.js';

export interface DigestStoreDeps {
  readonly dataDir: string;
  /** digest.json: what the user was already told, and their notification
   *  choice. */
  readonly statePath: string;
  readonly now: Clock;
  readonly getQueryProviders: (tier: 'daily' | 'hourly') => Promise<readonly ProviderSourceSpec[]>;
  readonly getQueryDimensions: () => Promise<DimensionsConfig>;
  readonly getQueryCostScope: () => Promise<CostScopeConfig>;
  readonly getAccountMap: () => Promise<Map<string, string>>;
  readonly getAccountReverseMap: () => Promise<Map<string, readonly string[]>>;
  readonly getOrgAccountsPath: () => Promise<string | undefined>;
  readonly runPreparedQuery: (sql: string, params: readonly unknown[], materialized?: boolean) => Promise<RawRow[]>;
  readonly rollupStore: Pick<RollupStore, 'resolveSource'>;
  /** How long to wait before running again a scan that a view's navigation
   *  cancelled. Tests shorten it. */
  readonly retryDelayMs?: number;
}

/** The days a scan after a sync always looks at again, ending with the newest
 *  settled one: billing data for them is still being restated. */
const RESCAN_DAYS = 7;
/** The furthest back a scan after a sync looks, however long ago the last one
 *  ran: older spend is for the page, not for a notification. */
const MAX_SCAN_BACK_DAYS = 31;
/** How many days before the ones it looks at a scan judges too. A finding is
 *  remembered by the day its run starts, and a run is cut at the first day
 *  judged: without these days, a run of several days was found again under a
 *  later start, and announced again, each time the days looked at moved past
 *  its first one. A move to a new level is a run of four days at most. */
const RUN_LOOKBEHIND_DAYS = 14;
/** A scan keeps every run it finds. Under the cap a page lists, larger drops
 *  and runs already announced would crowd a new increase out, and it would
 *  never be announced. */
const SCAN_THRESHOLDS: DigestThresholds = { ...DEFAULT_DIGEST_THRESHOLDS, maxFindings: Number.POSITIVE_INFINITY };
/** A cancelled scan (the renderer cancels pending queries on every
 *  navigation) is run again this many times. */
const SCAN_ATTEMPTS = 4;
const DEFAULT_RETRY_DELAY_MS = 5000;

/** The dimension ids whose values are account ids that the UI shows by name. */
const ACCOUNT_DIMENSION_IDS: ReadonlySet<string> = new Set(['account', 'account_id']);

interface DigestState {
  readonly notifications: boolean;
  /** Announced finding → the day it starts, which is when it can be dropped. */
  readonly announced: Readonly<Record<string, string>>;
  readonly unseen: number;
  /** The newest day a scan after a sync has judged. */
  readonly scannedThrough: string | null;
}

const EMPTY_STATE: DigestState = { notifications: true, announced: {}, unseen: 0, scannedThrough: null };

function parseState(raw: Readonly<Record<string, unknown>>): DigestState {
  const announced: Record<string, string> = {};
  const rawAnnounced = raw['announced'];
  if (typeof rawAnnounced === 'object' && rawAnnounced !== null) {
    for (const [key, day] of Object.entries(rawAnnounced)) {
      if (typeof day === 'string') announced[key] = day;
    }
  }
  const unseen = raw['unseen'];
  const scannedThrough = raw['scannedThrough'];
  return {
    notifications: raw['notifications'] !== false,
    announced,
    unseen: typeof unseen === 'number' && Number.isInteger(unseen) && unseen > 0 ? unseen : 0,
    scannedThrough: typeof scannedThrough === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(scannedThrough) ? scannedThrough : null,
  };
}

function statusOf(state: DigestState): DigestStatus {
  return { notificationsEnabled: state.notifications, unseen: state.unseen };
}

/** The enabled dimensions a digest looks at: one per physical column, in
 *  config order (built-ins, then tags). The resource-level columns are left
 *  out: a bill can hold millions of resources a month, and one row per
 *  resource per day over a quarter is more than a digest is worth. */
export function digestDimensions(dimensions: DimensionsConfig): DigestDimension[] {
  const out: DigestDimension[] = [];
  const seen = new Set<string>();
  const add = (id: string, label: string): void => {
    const column = columnForDimension(dimensions, id);
    if (seen.has(column) || RESOURCE_ROLLUP_KEY_COLUMNS.includes(column) || out.length >= MAX_DIGEST_SCAN_DIMENSIONS) return;
    seen.add(column);
    out.push({ id: asDimensionId(id), label });
  };
  for (const d of dimensions.builtIn) if (d.enabled !== false) add(d.name, d.label);
  for (const t of dimensions.tags) if (t.enabled !== false) add(tagDimColumn(t), t.label);
  return out;
}

/** What the providers have on disk, by billing-period month. A month's files
 *  hold a few rows dated in other months (late charges, credits: see
 *  period-days.ts), so a day with rows is not a day with data: the digest
 *  reads a day only when the month it is in was synced. */
export interface DigestCoverage {
  /** The months synced, for any provider. Null when a provider's months are
   *  not known: every day then counts. */
  readonly months: ReadonlySet<string> | null;
  /** The first day of the oldest month synced. */
  readonly oldestDay: DateString | null;
  /** The newest day, up to `cutoff`, of a synced month that has rows. Null
   *  when nothing is synced up to there. */
  readonly newestDay: DateString | null;
}

/** What the coverage reads of a provider. */
type ProviderPeriods = Pick<ProviderSourceSpec, 'availablePeriods' | 'periodDays'>;

const MONTH_PATTERN = /^\d{4}-\d{2}$/;

function lastDayOfMonth(month: string): DateString {
  return periodEnd(asDateString(`${month}-01`), 'monthly');
}

/** The month a billing-period name (`YYYY-MM`) stands for, or null. */
function monthOf(period: string): string | null {
  const month = period.slice(0, 7);
  return MONTH_PATTERN.test(month) ? month : null;
}

/** The days of a provider that may be its newest with data: the days its
 *  files hold when that is known, else the last day of each month synced (a
 *  month still running counts up to `cutoff`). */
function newestDayCandidates(provider: ProviderPeriods, cutoff: DateString): readonly string[] {
  if (periodDaysKnown(provider)) return Object.values(provider.periodDays ?? {}).flat();
  const out: string[] = [];
  for (const period of provider.availablePeriods ?? []) {
    const month = monthOf(period);
    if (month === null || `${month}-01` > cutoff) continue;
    const last = lastDayOfMonth(month);
    out.push(last < cutoff ? last : cutoff);
  }
  return out;
}

export function digestCoverage(providers: readonly ProviderPeriods[], cutoff: DateString): DigestCoverage {
  if (providers.some((p) => p.availablePeriods === undefined)) {
    return { months: null, oldestDay: null, newestDay: cutoff };
  }
  const months = new Set<string>();
  for (const provider of providers) {
    for (const period of provider.availablePeriods ?? []) {
      const month = monthOf(period);
      if (month !== null) months.add(month);
    }
  }
  let oldest: string | null = null;
  for (const month of months) {
    if (oldest === null || month < oldest) oldest = month;
  }
  let newest: string | null = null;
  for (const provider of providers) {
    for (const day of newestDayCandidates(provider, cutoff)) {
      if (day > cutoff || !months.has(day.slice(0, 7))) continue;
      if (newest === null || day > newest) newest = day;
    }
  }
  return {
    months,
    oldestDay: oldest === null ? null : asDateString(`${oldest}-01`),
    newestDay: newest === null ? null : asDateString(newest),
  };
}

/** Told what a scan after a sync found, and the currency its amounts are in. */
type FoundListener = (fresh: readonly DigestUnusualSpend[], status: DigestStatus, currency: WorkspaceCurrency) => void;

interface ScanContext {
  readonly dimensions: DimensionsConfig;
  readonly digestDims: readonly DigestDimension[];
  readonly providers: readonly ProviderSourceSpec[];
  readonly costScope: CostScopeConfig;
  readonly accountMap: Map<string, string>;
  readonly baseOpts: Omit<QueryContextOptions, 'materializedSource'>;
  readonly coverage: DigestCoverage;
  /** The newest settled day that has data, or the freshness cutoff when the
   *  workspace has none. */
  readonly newestDay: DateString;
}

/**
 * The "What changed" digest: unusual days and period-over-period movers for
 * every enabled dimension, computed on demand for any week or month, plus the
 * scan after a sync that finds what is new since the user was last told.
 *
 * Nothing but the user's notification choice and the list of findings already
 * announced is stored: a digest is always computed from the data as it is now,
 * so a changed alias, cost scope or late billing correction shows at once.
 */
export class DigestStore {
  private readonly deps: DigestStoreDeps;
  private readonly statusListeners = new Set<(status: DigestStatus) => void>();
  private readonly foundListeners = new Set<FoundListener>();
  private scanInFlight: Promise<readonly DigestUnusualSpend[]> | null = null;
  private scanAgain = false;

  constructor(deps: DigestStoreDeps) {
    this.deps = deps;
  }

  onStatusChanged(listener: (status: DigestStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => { this.statusListeners.delete(listener); };
  }

  /** Called when a scan after a sync finds increases the user has not been
   *  told about, largest first. */
  onFound(listener: FoundListener): () => void {
    this.foundListeners.add(listener);
    return () => { this.foundListeners.delete(listener); };
  }

  private emit(state: DigestState): DigestStatus {
    const status = statusOf(state);
    for (const listener of this.statusListeners) listener(status);
    return status;
  }

  /** digest.json as it is. A file that is missing, or that holds no JSON
   *  object, reads as the defaults: it is a cache of what was announced, and
   *  losing it costs one repeated notification. */
  private async readState(): Promise<DigestState> {
    try {
      const parsed = parseJsonObject(await readFile(this.deps.statePath, 'utf-8'));
      return parsed === null ? EMPTY_STATE : parseState(parsed);
    } catch (err: unknown) {
      if (!isEnoent(err)) logger.warn(`digest: state unreadable: ${err instanceof Error ? err.message : String(err)}`);
      return EMPTY_STATE;
    }
  }

  private async updateState(change: (state: DigestState) => DigestState): Promise<DigestState> {
    let next: DigestState = EMPTY_STATE;
    await updatePrefsFile(this.deps.statePath, (current) => {
      next = change(parseState(current));
      return { ...next };
    });
    return next;
  }

  async getStatus(): Promise<DigestStatus> {
    return statusOf(await this.readState());
  }

  async setNotificationsEnabled(enabled: boolean): Promise<DigestStatus> {
    return this.emit(await this.updateState((s) => ({ ...s, notifications: enabled })));
  }

  /** The user has the page open: nothing found so far is news any more. */
  async markSeen(): Promise<DigestStatus> {
    const state = await this.readState();
    if (state.unseen === 0) return statusOf(state);
    return this.emit(await this.updateState((s) => ({ ...s, unseen: 0 })));
  }

  /** The newest day the data on disk holds whole. A day is still being
   *  billed when it is synced, so the freshness lag counts from the newest
   *  daily sync of any provider, not from now: after two weeks without a
   *  sync, the last days synced are as partial as they were then, and would
   *  all read as drops. Counted from now when a provider has no recorded
   *  sync (files put there by hand). */
  private async settledThrough(providers: readonly ProviderSourceSpec[], lagDays: number | undefined): Promise<DateString> {
    const cutoff = freshnessCutoff(this.deps.now(), lagDays);
    let newest: DateString | null = null;
    for (const provider of providers) {
      const iso = await readTierLastSync(this.deps.dataDir, provider.name, 'daily');
      const syncedAt = iso === null ? Number.NaN : Date.parse(iso);
      if (Number.isNaN(syncedAt)) return cutoff;
      const day = freshnessCutoff(syncedAt, lagDays);
      if (newest === null || day > newest) newest = day;
    }
    return newest !== null && newest < cutoff ? newest : cutoff;
  }

  private async scanContext(): Promise<ScanContext> {
    const dimensions = await this.deps.getQueryDimensions();
    const costScope = await this.deps.getQueryCostScope();
    const providers = await this.deps.getQueryProviders('daily');
    const cutoff = await this.settledThrough(providers, costScope.lagDays);
    const coverage = digestCoverage(providers, cutoff);
    return {
      dimensions,
      digestDims: digestDimensions(dimensions),
      providers,
      costScope,
      accountMap: await this.deps.getAccountMap(),
      baseOpts: {
        dataDir: this.deps.dataDir,
        dimensions,
        orgAccountsPath: await this.deps.getOrgAccountsPath(),
        providers,
        accountReverseMap: await this.deps.getAccountReverseMap(),
        costScope,
      },
      coverage,
      newestDay: coverage.newestDay ?? cutoff,
    };
  }

  /** `baseOpts` reading the rollup when it holds every period and column the
   *  range needs, raw otherwise. */
  private optsFor(ctx: ScanContext, range: DigestDayRange, columns: readonly string[]): { opts: QueryContextOptions; materialized: boolean } {
    const source = resolveRollupSource(this.deps.rollupStore, ctx.providers, range, 'daily', [...columns, 'cost']);
    return { opts: { ...ctx.baseOpts, materializedSource: source }, materialized: source !== undefined };
  }

  /** Per-day cost of every value of every digest dimension over `range`, in
   *  one query. Account ids come back as the names the UI shows. */
  private async runScan(ctx: ScanContext, range: DigestDayRange, dims: readonly DigestDimension[] = ctx.digestDims): Promise<DigestScanRow[]> {
    if (range.start > range.end || providersEmptyForRange(ctx.providers, range)) return [];
    const ids = dims.map((d) => d.id);
    const { opts, materialized } = this.optsFor(ctx, range, ids.map((id) => columnForDimension(ctx.dimensions, id)));
    const query = buildDigestScanQuery({
      dateRange: range,
      dimensionIds: ids,
      // Half the smallest change either list keeps: see DigestScanParams.
      minEntityTotal: Math.min(DEFAULT_DIGEST_THRESHOLDS.minDayImpact, DEFAULT_DIGEST_THRESHOLDS.minMoverImpact) / 2,
      minEntityShare: Math.min(DEFAULT_DIGEST_THRESHOLDS.dayImpactShare, DEFAULT_DIGEST_THRESHOLDS.moverImpactShare) / 2,
    }, opts);
    logger.info('digest:scan', { dimensions: ids.length, materialized });
    const rows = await this.deps.runPreparedQuery(query.sql, query.params, materialized);
    const { months } = ctx.coverage;
    return rows
      .map((row) => this.scanRow(ctx, dims, row))
      .filter((row) => months === null || months.has(row.date.slice(0, 7)));
  }

  private scanRow(ctx: ScanContext, dims: readonly DigestDimension[], row: RawRow): DigestScanRow {
    const date = toStr(row['date']).slice(0, 10);
    const cost = toNum(row['cost']);
    for (const [i, dimension] of dims.entries()) {
      const value = row[digestScanColumn(i)];
      if (typeof value !== 'string') continue;
      const entity = ACCOUNT_DIMENSION_IDS.has(dimension.id) ? resolveEntityName(value, ctx.accountMap) : value;
      return { dimension: dimension.id, entity, date, cost };
    }
    return { dimension: null, entity: '', date, cost };
  }

  /** The strip's totals: the days of `range` that have data, summed by week
   *  or month. Periods before the first one with data are left off. */
  private async periodTotals(ctx: ScanContext, range: DigestDayRange, granularity: DigestGranularity): Promise<DigestPeriodTotal[]> {
    const totals = new Map<string, number>();
    for (const row of await this.runScan(ctx, range, [])) {
      const start = periodStart(asDateString(row.date), granularity);
      totals.set(start, (totals.get(start) ?? 0) + row.cost);
    }
    if (totals.size === 0) return [];
    const out: DigestPeriodTotal[] = [];
    for (const start of periodStartsInRange(range, granularity)) {
      const total = totals.get(start);
      if (total === undefined && out.length === 0) continue;
      out.push({ start, end: periodEnd(start, granularity), label: formatPeriodLabel(start, granularity), total: asDollars(total ?? 0) });
    }
    return out;
  }

  async getDigest(params: DigestParams): Promise<DigestResult> {
    const ctx = await this.scanContext();
    const window = digestWindow(params.granularity, params.day ?? ctx.newestDay, ctx.newestDay);
    const rows = window.scan === null ? [] : await this.runScan(ctx, window.scan);
    const history = await this.periodTotals(ctx, window.history, params.granularity);
    const { oldestDay } = ctx.coverage;
    return buildDigest({
      window,
      rows,
      dimensions: ctx.digestDims,
      history,
      newestDay: ctx.coverage.newestDay,
      oldestDay: oldestDay === null ? history[0]?.start ?? null : periodStart(oldestDay, params.granularity),
    });
  }

  /** Look at the days synced since the last scan for unusual increases the
   *  user has not been told about, and remember them as announced. Returns
   *  the new ones, largest first. One scan runs at a time: a call during one
   *  makes it run once more when it ends, and gets that later result's
   *  promise only if it asks again. */
  scan(): Promise<readonly DigestUnusualSpend[]> {
    if (this.scanInFlight !== null) {
      this.scanAgain = true;
      return this.scanInFlight;
    }
    const run = this.scanWithRetry().finally(() => {
      this.scanInFlight = null;
      if (this.scanAgain) {
        this.scanAgain = false;
        // Nobody holds this scan's promise: its failure is logged here.
        void this.scan().catch((err: unknown) => {
          logger.warn(`digest: scan failed: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    });
    this.scanInFlight = run;
    return run;
  }

  private async scanWithRetry(attempt = 1): Promise<readonly DigestUnusualSpend[]> {
    try {
      return await this.scanOnce();
    } catch (err: unknown) {
      if (!isQueryCancelled(err) || attempt >= SCAN_ATTEMPTS) throw err;
      await sleep(this.deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
      return this.scanWithRetry(attempt + 1);
    }
  }

  private async scanOnce(): Promise<readonly DigestUnusualSpend[]> {
    const ctx = await this.scanContext();
    const before = await this.readState();
    const end = ctx.newestDay;
    const fromLastScan = before.scannedThrough === null ? end : addDays(before.scannedThrough, 1);
    const rescanFrom = addDays(end, -(RESCAN_DAYS - 1));
    const earliest = addDays(end, -(MAX_SCAN_BACK_DAYS - 1));
    let start = fromLastScan < rescanFrom ? fromLastScan : rescanFrom;
    if (start < earliest) start = earliest;

    // Judged from earlier than `start`, so a run that began before it is
    // found under the day it was announced by (RUN_LOOKBEHIND_DAYS).
    const judgeFrom = addDays(start, -RUN_LOOKBEHIND_DAYS);
    const scanStart = addDays(judgeFrom, -DIGEST_LOOKBACK_DAYS);
    const rows = await this.runScan(ctx, { start: scanStart, end });
    const index = indexDigestScan(rows);
    const findings = findUnusualSpend({
      index,
      dimensions: informativeDimensions(index, ctx.digestDims),
      judge: { start: judgeFrom, end },
      since: start,
      scanStart,
      thresholds: SCAN_THRESHOLDS,
    });

    // The furthest day a later scan can judge: its days end no earlier than
    // this one's.
    const forgetBefore = addDays(earliest, -RUN_LOOKBEHIND_DAYS);
    let fresh: DigestUnusualSpend[] = [];
    const state = await this.updateState((current) => {
      fresh = unannouncedIncreases(findings, new Set(Object.keys(current.announced)));
      const announced: Record<string, string> = {};
      // A finding that starts before the furthest day a scan can judge again
      // can never come back: forget it.
      for (const [key, day] of Object.entries(current.announced)) if (day >= forgetBefore) announced[key] = day;
      for (const finding of fresh) announced[unusualSpendKey(finding)] = finding.start;
      return { ...current, announced, unseen: current.unseen + fresh.length, scannedThrough: end };
    });
    if (fresh.length > 0) {
      const status = this.emit(state);
      const currency = workspaceCurrencyOf(ctx.providers);
      for (const listener of this.foundListeners) listener(fresh, status, currency);
    }
    return fresh;
  }
}
