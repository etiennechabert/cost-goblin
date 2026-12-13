import {
  asDimensionId,
  asDollars,
  asDateString,
  assertDateString,
  capDateRange,
  CHARGE_PERIOD_START_UTC_SQL,
  computePeriodsInRange,
  providerBranchesForRange,
  daysBefore,
  DEFAULT_LAG_DAYS,
  freshnessCutoff,
  listLocalMonths,
  logger,
  sqlStringLiteral,
  tagDimColumn,
  trailingWindow,
  UNKNOWN_WORKSPACE_CURRENCY,
  unmetRequirement,
  workspaceCapabilities,
  workspaceCurrencyOf,
} from '@costgoblin/core';
import type {
  DateRange,
  DimensionId,
  DimensionsConfig,
  Dollars,
  ProviderSourceSpec,
  QueryContextOptions,
  Requirement,
  WorkspaceCurrency,
} from '@costgoblin/core';
import type { McpContext } from '../context.js';
import { redactHome, toSingleLine } from '../formatters/neutralize.js';
import { formatResult, type DataCoverage, type ResponseFormat, type StructuredResult } from '../formatters/result.js';

export function toNum(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  return 0;
}

export function toStr(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return '';
}

/** Monday of the week containing a YYYY-MM-DD UTC date, as YYYY-MM-DD — the
 *  shared week-bucket key for the weekly trend views. */
export function mondayOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDay();
  const monday = new Date(d.getTime() - ((day === 0 ? 6 : day - 1) * 86_400_000));
  return monday.toISOString().slice(0, 10);
}

/** Validate and brand a caller-supplied date range. The MCP schema already
 *  enforces YYYY-MM-DD, but the brand is what every query builder trusts, so
 *  it must not be an unchecked cast: throws SecurityError otherwise. */
export function toDateRange(dr: { start: string; end: string }): DateRange {
  assertDateString(dr.start);
  assertDateString(dr.end);
  return { start: asDateString(dr.start), end: asDateString(dr.end) };
}

/** The `windowDays` days ending `lagDays` (default lag when unset) before
 *  `nowMs` (the context's injected clock, never Date). */
export function defaultDateRange(nowMs: number, lagDays?: number, windowDays = 30): DateRange {
  const { start, end } = trailingWindow(nowMs, lagDays ?? DEFAULT_LAG_DAYS, windowDays);
  return { start: asDateString(start), end: asDateString(end) };
}

/** The range a tool queries, or why it can't: a range lying entirely within
 *  the cost scope's freshness lag has nothing to read. */
export type ToolDateRange =
  /** `cappedAt`: the cutoff the requested range was cut back to, else null. */
  | { readonly kind: 'range'; readonly dateRange: DateRange; readonly cappedAt: string | null }
  | { readonly kind: 'within-lag'; readonly requested: DateRange; readonly cutoff: string };

/** The range asked for (validated), else the `defaultDays` ending at the cost
 *  scope's freshness lag; capped at that lag either way, as the app's
 *  dashboards are: the newest days are still being consolidated. */
export async function resolveToolDateRange(
  ctx: McpContext,
  requested: { start: string; end: string } | undefined,
  defaultDays = 30,
): Promise<ToolDateRange> {
  const { lagDays } = await ctx.getCostScope();
  const nowMs = ctx.now();
  if (requested === undefined) return { kind: 'range', dateRange: defaultDateRange(nowMs, lagDays, defaultDays), cappedAt: null };
  const range = toDateRange(requested);
  const cutoff = freshnessCutoff(nowMs, lagDays);
  const capped = capDateRange(range, cutoff);
  if (capped === null) return { kind: 'within-lag', requested: range, cutoff };
  return { kind: 'range', dateRange: capped, cappedAt: capped === range ? null : cutoff };
}

export function toDimensionId(raw: string): DimensionId {
  return asDimensionId(raw);
}

export { toFilterMap } from '@costgoblin/core';

export function toDollars(n: number): Dollars {
  return asDollars(n);
}

/** ProviderSourceSpec list for QueryContextOptions: EVERY configured
 *  provider with its own on-disk months (the host's own list when it gives
 *  one, which also says which days each month holds), or [] when none is
 *  configured. */
export async function getQueryProviders(
  ctx: McpContext,
  tier: 'daily' | 'hourly',
): Promise<readonly ProviderSourceSpec[]> {
  if (ctx.getQueryProviders !== undefined) return ctx.getQueryProviders(tier);
  const config = await ctx.getConfig().catch(() => null);
  if (config === null) return [];
  return Promise.all(config.providers.map(async provider => {
    const availablePeriods = await listLocalMonths(ctx.dataDir, provider.name, tier);
    return { name: provider.name, type: provider.type, availablePeriods };
  }));
}

/** The currency the workspace's amounts are in, for an answer that carries
 *  no coverage (`computeDataCoverage` names it otherwise). Such an answer
 *  reads no billing file, so when the providers can't be listed (the host
 *  reads the files' days and currencies for it, and its query engine can be
 *  down) the currency is unknown, not a reason to fail the answer. */
export async function getWorkspaceCurrency(ctx: McpContext): Promise<WorkspaceCurrency> {
  try {
    return workspaceCurrencyOf(await getQueryProviders(ctx, 'daily'));
  } catch {
    return UNKNOWN_WORKSPACE_CURRENCY;
  }
}

export async function buildQueryContextOpts(
  ctx: McpContext,
  dateRange: DateRange,
  tier: 'daily' | 'hourly' = 'daily',
): Promise<{ opts: QueryContextOptions; empty: boolean }> {
  const dimensions = await ctx.getQueryDimensions();
  const accountReverseMap = await ctx.getAccountReverseMap();
  const orgPath = await ctx.getOrgAccountsPath();
  const costScope = await ctx.getCostScope();
  const providers = await getQueryProviders(ctx, tier);

  // Empty only when NO provider has a billing period holding a day of the range.
  const anyData = providerBranchesForRange(providers, dateRange).length > 0;

  if (!anyData) {
    logger.debug('query:plan', { tier, mode: 'empty', requestedMonths: computePeriodsInRange(dateRange).length, providers: providers.length });
    return {
      opts: { dataDir: ctx.dataDir, dimensions, orgAccountsPath: orgPath, providers, accountReverseMap, costScope },
      empty: true,
    };
  }

  const matSource = ctx.materializedBase.getSource(dateRange, tier);
  const opts: QueryContextOptions = {
    dataDir: ctx.dataDir,
    dimensions,
    orgAccountsPath: orgPath,
    providers,
    accountReverseMap,
    costScope,
    materializedSource: matSource,
  };
  return { opts, empty: false };
}

export function resolveEntityName(entity: string, accountMap: Map<string, string>): string {
  return accountMap.get(entity) ?? entity;
}

/** The one sink for every tool error. Messages can echo billing values (a
 *  DuckDB conversion error quotes the offending cell) and local paths (Parquet
 *  IO errors), so the message is put on one line and the home directory is
 *  replaced with `~`. Do not log the unredacted message here. */
export function toolError(message: string): { content: [{ type: 'text'; text: string }]; isError: true } {
  return { content: [{ type: 'text' as const, text: `Error: ${toSingleLine(redactHome(message))}` }], isError: true as const };
}

export function toolResult(text: string): { content: [{ type: 'text'; text: string }] } {
  return { content: [{ type: 'text' as const, text }] };
}

export function structuredToolResult(
  result: StructuredResult,
  format: ResponseFormat,
): { content: [{ type: 'text'; text: string }] } {
  return toolResult(formatResult(result, format));
}

/** What a tool answers in place of running when the workspace's billing
 *  sources lack what it requires (the reason its plugin gives), or null when
 *  it can run. The tool stays listed: the sources can change while a client
 *  is connected, and the answer tells the assistant why there is nothing. */
export async function unavailableResult(
  ctx: McpContext,
  requires: Requirement,
): Promise<{ content: [{ type: 'text'; text: string }] } | null> {
  const config = await ctx.getConfig();
  const reason = unmetRequirement(requires, workspaceCapabilities(config.providers.map(p => p.type)));
  return reason === null ? null : toolResult(`Not available for this workspace's billing source. ${reason}`);
}

export async function emptyRangeResult(
  ctx: McpContext,
  dateRange: { readonly start: string; readonly end: string },
  format: ResponseFormat,
  title: string,
): Promise<{ content: [{ type: 'text'; text: string }] }> {
  const coverage = await computeDataCoverage(ctx, dateRange);
  const result: StructuredResult = {
    title,
    coverage,
    notes: [`*No data available for the requested range ${dateRange.start} to ${dateRange.end}. See coverage banner above for what is available.*`],
  };
  return structuredToolResult(result, format);
}

/** The answer to a range lying entirely within the freshness lag: no query
 *  runs, and the note says which days can be asked for instead. */
export async function withinLagResult(
  ctx: McpContext,
  range: { readonly requested: DateRange; readonly cutoff: string },
  format: ResponseFormat,
  title: string,
): Promise<{ content: [{ type: 'text'; text: string }] }> {
  const { requested, cutoff } = range;
  const result: StructuredResult = {
    title: `${title} (${requested.start} to ${requested.end})`,
    coverage: await computeDataCoverage(ctx),
    notes: [`*No data for ${requested.start} to ${requested.end}: the cost scope's freshness lag leaves out the days after ${cutoff}, whose billing data is still being consolidated. Ask for a range ending on or before ${cutoff}.*`],
  };
  return structuredToolResult(result, format);
}

export function resolveFormat(raw: string | undefined): ResponseFormat {
  if (raw === 'json' || raw === 'csv' || raw === 'markdown') return raw;
  return 'markdown';
}

function computeMissingMonthsBetween(available: readonly string[]): string[] {
  if (available.length === 0) return [];
  const set = new Set(available);
  const first = available[0];
  const last = available.at(-1);
  if (first === undefined || last === undefined) return [];
  const [fy, fm] = first.split('-').map(Number);
  const [ly, lm] = last.split('-').map(Number);
  if (fy === undefined || fm === undefined || ly === undefined || lm === undefined) return [];
  const missing: string[] = [];
  let y = fy;
  let m = fm;
  while (y < ly || (y === ly && m <= lm)) {
    const key = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
    if (!set.has(key)) missing.push(key);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return missing;
}

/** `cappedAt`: the freshness cutoff the requested range was cut back to
 *  (ToolDateRange), so the banner can say so. */
export async function computeDataCoverage(
  ctx: McpContext,
  dateRange?: { readonly start: string; readonly end: string },
  cappedAt: string | null = null,
): Promise<DataCoverage> {
  const { computePeriodsInRange } = await import('@costgoblin/core');
  // Coverage must describe the SAME data the query tools return, and those
  // union every configured provider (getQueryProviders). Computing it off the
  // first provider alone reported "no synced data" while a later provider's
  // rows came back in the query — actively misleading the MCP client.
  const providers = await getQueryProviders(ctx, 'daily');
  const available = [...new Set(providers.flatMap(p => p.availablePeriods ?? []))].sort((a, b) => a.localeCompare(b));
  // What the amounts of the answer are in: the files' own billing currency,
  // or the one the same providers' queries convert them to.
  const currency = workspaceCurrencyOf(providers);
  if (available.length === 0) {
    return {
      availableMonths: [],
      latestDay: null,
      lagDays: null,
      earliestDay: null,
      missingPeriods: [],
      missingInRange: dateRange !== undefined ? computePeriodsInRange(dateRange) : [],
      totalDays: null,
      ...(cappedAt === null ? {} : { cappedAt }),
      currency,
    };
  }
  const earliestMonth = available[0];
  const latestMonth = available.at(-1);
  let latestDay: string | null = null;
  if (latestMonth !== undefined) {
    // The overall latest day lives in the overall latest month — but more than
    // one provider may hold that month, so MAX() must span every provider that
    // has it, not just the first. One read per provider: read together, the
    // first file's timestamp type wins, and a naive GCP timestamp read as an
    // AWS file's TIMESTAMPTZ is taken in the session zone.
    const perProvider = providers
      .filter(p => (p.availablePeriods ?? []).includes(latestMonth))
      .map(p => {
        const glob = sqlStringLiteral(`${ctx.dataDir}/${String(p.name)}/raw/daily-${latestMonth}/*.parquet`);
        return `SELECT MAX(${CHARGE_PERIOD_START_UTC_SQL}) AS t FROM read_parquet(${glob})`;
      });
    if (perProvider.length > 0) {
      try {
        const rows = await ctx.runQuery(
          `SELECT MAX(t)::DATE::VARCHAR AS d FROM (${perProvider.join(' UNION ALL ')})`,
        );
        const v = rows[0]?.['d'];
        if (typeof v === 'string' && v.length >= 10) latestDay = v.slice(0, 10);
      } catch { /* fall through */ }
    }
  }
  const earliestDay = earliestMonth !== undefined ? `${earliestMonth}-01` : null;

  let lagDays: number | null = null;
  if (latestDay !== null) {
    const latestMs = new Date(`${latestDay}T00:00:00Z`).getTime();
    const todayMs = new Date(`${daysBefore(ctx.now(), 0)}T00:00:00Z`).getTime();
    lagDays = Math.max(0, Math.round((todayMs - latestMs) / 86_400_000));
  }

  let totalDays: number | null = null;
  if (earliestDay !== null && latestDay !== null) {
    const startMs = new Date(`${earliestDay}T00:00:00Z`).getTime();
    const endMs = new Date(`${latestDay}T00:00:00Z`).getTime();
    totalDays = Math.round((endMs - startMs) / 86_400_000) + 1;
  }

  const missingPeriods = computeMissingMonthsBetween(available);
  const requestedPeriods = dateRange !== undefined ? computePeriodsInRange(dateRange) : [];
  const availableSet = new Set(available);
  const missingInRange = requestedPeriods.filter(p => !availableSet.has(p));

  return {
    availableMonths: available,
    latestDay,
    lagDays,
    earliestDay,
    missingPeriods,
    missingInRange,
    totalDays,
    ...(cappedAt === null ? {} : { cappedAt }),
    currency,
  };
}

export function lookupDimension(dimensionId: string, dimensions: DimensionsConfig): { label: string; found: boolean } {
  const builtIn = dimensions.builtIn.find(d => d.name === dimensionId);
  if (builtIn !== undefined) return { label: builtIn.label, found: true };
  const tag = dimensions.tags.find(d => tagDimColumn(d) === dimensionId);
  if (tag !== undefined) return { label: tag.label, found: true };
  return { label: dimensionId, found: false };
}

export type { RawRow } from '../context.js';
