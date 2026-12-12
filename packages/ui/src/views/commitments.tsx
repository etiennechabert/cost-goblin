import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CommitmentCoverageRow,
  CommitmentRow,
  CommitmentSeriesPoint,
  CommitmentTotals,
  CommitmentTypeTotals,
  CommitmentUsagePoint,
  CommitmentUsageResult,
  CommitmentUsageTotals,
  CommitmentsResult,
  Dimension,
  DimensionId,
  FilterMap,
  QueryState,
} from '@costgoblin/core/browser';
import { EMPTY_COMMITMENT_TOTALS, asDateString, asDimensionId, asTagValue, commitmentMetrics, commitmentOptionLabel } from '@costgoblin/core/browser';
import type { SortingState } from '@tanstack/react-table';
import { useCostApi } from '../hooks/use-cost-api.js';
import { useSeriesColors } from '../hooks/use-palette.js';
import { useQuery } from '../hooks/use-query.js';
import { useViewDateRange } from '../hooks/use-view-date-range.js';
import { filtersEmptyGroup } from '../lib/agg-column.js';
import { EMPTY_VALUE_LABEL, getDimensionId } from '../lib/dimensions.js';
import type { SeriesColors } from '../lib/palette.js';
import { fillRangeBuckets } from '../lib/period-fill.js';
import type { TableColumn } from '../lib/table-types.js';
import { CoinRainLoader } from '../components/coin-rain-loader.js';
import { DataTable } from '../components/data-table.js';
import { DateRangePicker } from '../components/date-range-picker.js';
import type { Granularity } from '../components/date-range-picker.js';
import { DimensionSelector } from '../components/dimension-selector.js';
import { FilterBar } from '../components/filter-bar.js';
import { formatDate, formatDollars, formatShare } from '../components/format.js';
import { SegmentBarChart } from '../components/segment-bar-chart.js';
import type { SegmentBar, SegmentSeries } from '../components/segment-bar-chart.js';

const NO_RATE = '—';

function rate(fraction: number | null): string {
  return fraction === null ? NO_RATE : formatShare(fraction);
}

/** The last segment of a commitment id: an ARN's own name, the part that
 *  tells one reservation from the next. */
function shortCommitmentId(id: string): string {
  const tail = id.slice(Math.max(id.lastIndexOf('/'), id.lastIndexOf(':')) + 1);
  return tail.length > 0 ? tail : id;
}

interface TileProps {
  readonly label: string;
  readonly value: string;
  readonly detail: string;
  readonly tone?: 'positive' | 'negative' | undefined;
}

function Tile({ label, value, detail, tone }: Readonly<TileProps>) {
  let color = 'text-text-primary';
  if (tone === 'positive') color = 'text-positive';
  else if (tone === 'negative') color = 'text-negative';
  return (
    <div role="group" aria-label={label} className="rounded-xl border border-border bg-bg-secondary px-5 py-4">
      <p className="text-xs font-medium uppercase tracking-wider text-text-secondary">{label}</p>
      <p className={`mt-2 text-3xl font-bold tabular-nums ${color}`}>{value}</p>
      <p className="mt-1 text-xs text-text-muted">{detail}</p>
    </div>
  );
}

/** Whether an unused cost is worth calling unused: half a cent or more, the
 *  least that shows as other than $0.00. Providers write lines far smaller
 *  than that. */
function hasUnused(row: { readonly unusedCost: number }): boolean {
  return row.unusedCost >= 0.005;
}

/** Where the unused cost sits. An export that writes CommitmentDiscountStatus
 *  without CommitmentDiscountId has unused cost and no commitment to list. */
function unusedDetail(totals: CommitmentTotals, unusedCount: number, capped: boolean): string {
  if (unusedCount > 0) return `Across ${unusedCount.toLocaleString()}${capped ? '+' : ''} commitment${unusedCount === 1 ? '' : 's'}`;
  return hasUnused(totals) ? 'On lines that name no commitment' : 'Every commitment was used in full';
}

function Tiles({ totals, unusedCount, unusedCountCapped }: Readonly<{ totals: CommitmentTotals; unusedCount: number; unusedCountCapped: boolean }>) {
  const m = commitmentMetrics(totals);
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
      <Tile
        label="Effective savings rate"
        value={rate(m.effectiveSavingsRate)}
        detail={`${formatDollars(m.netSavings)} saved on ${formatDollars(m.eligibleOnDemandCost)} of eligible usage`}
        tone={m.netSavings < 0 ? 'negative' : undefined}
      />
      <Tile
        label="Net savings"
        value={formatDollars(m.netSavings)}
        detail={`${formatDollars(totals.coveredOnDemandCost - totals.usedCost)} off the covered usage, less ${formatDollars(totals.unusedCost)} unused`}
        tone={m.netSavings < 0 ? 'negative' : 'positive'}
      />
      <Tile
        label="Coverage"
        value={rate(m.coverage)}
        detail={`${formatDollars(totals.uncoveredOnDemandCost)} of eligible usage ran on demand`}
      />
      <Tile
        label="Utilization"
        value={rate(m.utilization)}
        detail={`${formatDollars(totals.usedCost)} used of ${formatDollars(m.commitmentCost)} committed`}
      />
      <Tile
        label="Unused commitment"
        value={formatDollars(totals.unusedCost)}
        detail={unusedDetail(totals, unusedCount, unusedCountCapped)}
        tone={hasUnused(totals) ? 'negative' : undefined}
      />
    </div>
  );
}

function TypeTable({ types }: Readonly<{ types: readonly CommitmentTypeTotals[] }>) {
  if (types.length === 0) return null;
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-bg-secondary/30">
      <table className="w-full text-xs">
        <caption className="sr-only">Commitments by type</caption>
        <thead>
          <tr className="border-b border-border text-left text-text-secondary">
            <th scope="col" className="px-4 py-2 font-medium">Type</th>
            <th scope="col" className="px-4 py-2 text-right font-medium">Cost</th>
            <th scope="col" className="px-4 py-2 text-right font-medium">Unused</th>
            <th scope="col" className="px-4 py-2 text-right font-medium">Utilization</th>
            <th scope="col" className="px-4 py-2 text-right font-medium">Covered usage, on demand</th>
            <th scope="col" className="px-4 py-2 text-right font-medium">Net savings</th>
            <th scope="col" className="px-4 py-2 text-right font-medium">Savings rate</th>
          </tr>
        </thead>
        <tbody>
          {types.map((t) => {
            const m = commitmentMetrics(t);
            return (
              <tr key={t.type} className="border-b border-border-subtle last:border-b-0">
                <th scope="row" className="px-4 py-2 text-left font-medium text-text-primary">{t.type}</th>
                <td className="px-4 py-2 text-right tabular-nums text-text-primary">{formatDollars(m.commitmentCost)}</td>
                <td className={`px-4 py-2 text-right tabular-nums ${hasUnused(t) ? 'text-negative' : 'text-text-secondary'}`}>{formatDollars(t.unusedCost)}</td>
                <td className="px-4 py-2 text-right tabular-nums text-text-primary">{rate(m.utilization)}</td>
                <td className="px-4 py-2 text-right tabular-nums text-text-secondary">{formatDollars(t.coveredOnDemandCost)}</td>
                <td className={`px-4 py-2 text-right tabular-nums ${m.netSavings < 0 ? 'text-negative' : 'text-positive'}`}>{formatDollars(m.netSavings)}</td>
                {/* A type's own rate: its net savings over the usage it covered. */}
                <td className="px-4 py-2 text-right tabular-nums text-text-primary">{rate(m.effectiveSavingsRate)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const ON_DEMAND_KEY = 'on-demand';
const ON_DEMAND_COLOR = 'rgb(from var(--color-text-muted) r g b / 0.55)';

interface Charts {
  readonly coverageSeries: readonly SegmentSeries[];
  readonly coverageBars: readonly SegmentBar[];
  readonly useBars: readonly SegmentBar[];
}

const USE_SERIES: readonly SegmentSeries[] = [
  { key: 'used', label: 'Used', color: 'var(--color-accent)' },
  { key: 'unused', label: 'Unused', color: 'var(--color-negative)' },
];

const COVERAGE_CHART_TITLE = 'Eligible usage, at on-demand cost';

function emptyPoint(date: string): CommitmentSeriesPoint {
  return { date: asDateString(date), ...EMPTY_COMMITMENT_TOTALS, coveredByType: {} };
}

/** The covered share of some eligible usage, as `commitmentMetrics` works it
 *  out for the whole page: null with none to cover. Usage holds no unused
 *  commitment. */
function usageCoverage(usage: CommitmentUsageTotals): number | null {
  return commitmentMetrics({ ...usage, unusedCost: EMPTY_COMMITMENT_TOTALS.unusedCost }).coverage;
}

function coverageBar(date: string, p: CommitmentUsagePoint | undefined): SegmentBar {
  if (p === undefined) return { date, values: { [ON_DEMAND_KEY]: 0 }, note: `Coverage ${NO_RATE}` };
  return {
    date,
    values: { ...p.coveredByType, [ON_DEMAND_KEY]: p.uncoveredOnDemandCost },
    note: `Coverage ${rate(usageCoverage(p))}`,
  };
}

/** The charts of `result`. `usage` is the eligible usage a filter keeps, null
 *  for all of it: the coverage bars are then its buckets, on the axis of the
 *  whole result's so the two charts stay bar for bar. */
function buildCharts(
  result: CommitmentsResult,
  usage: CommitmentUsageResult | null,
  typeColor: SeriesColors,
  range: { readonly start: string; readonly end: string },
  granularity: Granularity,
): Charts {
  // The types are series like any dashboard's, colored by name; the on-demand
  // part and the used/unused split are roles, with a color for what they mean.
  // Under a filter the legend keeps every type of the period, in its color:
  // a type the filter leaves nothing of reads as an empty part, not a recolor.
  const coverageSeries: SegmentSeries[] = [
    ...result.byType.map((t): SegmentSeries => ({ key: t.type, label: `Covered: ${t.type}`, color: typeColor(t.type) })),
    { key: ON_DEMAND_KEY, label: 'On demand', color: ON_DEMAND_COLOR },
  ];
  // The result has no point for a day, week or month with nothing in it. The
  // bars sit side by side under an axis labelled at its two ends only, so
  // each bucket of the range gets one, as on the dashboards' bar chart. Hours
  // are left as read, as on the cost pages: the hourly files have usage in
  // every hour they hold.
  const points = fillRangeBuckets(result.series, range, granularity, emptyPoint);
  const filtered = usage === null ? null : new Map(usage.series.map(p => [p.date, p]));
  const coverageBars = points.map(p => coverageBar(p.date, filtered === null ? p : filtered.get(p.date)));
  const useBars = points.map((p): SegmentBar => ({
    date: p.date,
    values: { used: p.usedCost, unused: p.unusedCost },
    note: `Utilization ${rate(commitmentMetrics(p).utilization)}`,
  }));
  return { coverageSeries, coverageBars, useBars };
}

interface CoverageView {
  readonly entity: string;
  readonly eligible: number;
  readonly covered: number;
  readonly onDemand: number;
  readonly coverage: number | null;
  readonly savings: number;
}

function toCoverageView(row: CommitmentCoverageRow): CoverageView {
  const eligible = row.coveredOnDemandCost + row.uncoveredOnDemandCost;
  return {
    entity: row.entity,
    eligible,
    covered: row.coveredOnDemandCost,
    onDemand: row.uncoveredOnDemandCost,
    coverage: usageCoverage(row),
    savings: row.coveredOnDemandCost - row.usedCost,
  };
}

function dollarsCell(v: unknown): string {
  return typeof v === 'number' ? formatDollars(v) : '';
}

function rateCell(v: unknown): string {
  return typeof v === 'number' ? formatShare(v) : NO_RATE;
}

const ENTITY_COLUMN = 'entity';

function coverageColumns(dimensionLabel: string, dimensionId: DimensionId | null): readonly TableColumn<CoverageView>[] {
  return [
    // A name is a button that adds it to the usage filters, the group with no
    // value included where a filter on '' keeps that group. Accounts are
    // shown by name and filtered by id: one with a blank name is no such group.
    {
      id: ENTITY_COLUMN, header: dimensionLabel, accessorFn: r => r.entity, cell: v => (v === '' ? EMPTY_VALUE_LABEL : String(v)), truncate: true,
      dimId: dimensionId, clickable: true, emptyLabel: dimensionId !== null && filtersEmptyGroup(dimensionId) ? EMPTY_VALUE_LABEL : undefined,
    },
    { id: 'eligible', header: 'Eligible usage', align: 'right', mono: true, accessorFn: r => r.eligible, cell: dollarsCell },
    { id: 'covered', header: 'Covered', align: 'right', mono: true, accessorFn: r => r.covered, cell: dollarsCell },
    { id: 'onDemand', header: 'On demand', align: 'right', mono: true, accessorFn: r => r.onDemand, cell: dollarsCell },
    // An entity with no rate has no value: it sorts below a real 0%, and a
    // CSV export leaves its cell empty.
    { id: 'coverage', header: 'Coverage', align: 'right', mono: true, accessorFn: r => r.coverage ?? undefined, sortUndefined: -1, cell: rateCell },
    { id: 'savings', header: 'Savings', align: 'right', mono: true, accessorFn: r => r.savings, cell: dollarsCell },
  ];
}

interface CommitmentView extends CommitmentRow {
  readonly cost: number;
  readonly utilization: number | null;
  readonly netSavings: number;
  /** Its fee stopped on or before the last day shown: over the period it
   *  went from running to gone, and nothing can be done about it any more. */
  readonly ended: boolean;
}

function toCommitmentView(row: CommitmentRow, lastDay: string): CommitmentView {
  const cost = row.usedCost + row.unusedCost;
  return {
    ...row,
    cost,
    utilization: cost > 0 ? row.usedCost / cost : null,
    netSavings: row.coveredOnDemandCost - cost,
    ended: row.endsAt !== null && row.endsAt.slice(0, 10) <= lastDay,
  };
}

/** A fee's minute (`YYYY-MM-DD HH:MM`), with the zone it is in. */
function minuteLabel(minute: string | null): string {
  return minute === null ? '' : `${minute} UTC`;
}

const COMMITMENT_COLUMNS: readonly TableColumn<CommitmentView>[] = [
  // The whole id is the value, so a CSV export can be matched back to the
  // provider's console; the cell shows the part that tells two apart.
  { id: 'id', header: 'Commitment', accessorFn: r => r.id, cell: (_v, r) => shortCommitmentId(r.id), mono: true, truncate: true },
  { id: 'type', header: 'Type', accessorFn: r => r.type },
  { id: 'details', header: 'Details', accessorFn: r => (r.description.length > 0 ? r.description : r.skuMeter), truncate: true },
  { id: 'service', header: 'Service', accessorFn: r => r.service, truncate: true },
  { id: 'region', header: 'Region', accessorFn: r => r.region },
  { id: 'account', header: 'Account', accessorFn: r => (r.accountName.length > 0 ? r.accountName : r.accountId), truncate: true },
  // The minute is the value, for sorting and for a CSV export; the cell shows its day.
  { id: 'end', header: 'Ended', accessorFn: r => r.endsAt ?? undefined, sortUndefined: 'last', cell: v => (typeof v === 'string' ? formatDate(v.slice(0, 10)) : '') },
  { id: 'cost', header: 'Cost', align: 'right', mono: true, accessorFn: r => r.cost, cell: dollarsCell },
  { id: 'unused', header: 'Unused', align: 'right', mono: true, accessorFn: r => r.unusedCost, cell: dollarsCell },
  { id: 'utilization', header: 'Utilization', align: 'right', mono: true, accessorFn: r => r.utilization ?? undefined, sortUndefined: -1, cell: rateCell },
  { id: 'netSavings', header: 'Net savings', align: 'right', mono: true, accessorFn: r => r.netSavings, cell: dollarsCell },
];

function Detail({ label, value, mono }: Readonly<{ label: string; value: string; mono?: boolean }>) {
  return (
    <div className="flex min-w-0 gap-1.5 py-0.5">
      <span className="shrink-0 text-text-muted">{label}</span>
      <span className={`truncate text-text-primary ${mono === true ? 'font-mono' : ''}`} title={value}>{value.length > 0 ? value : NO_RATE}</span>
    </div>
  );
}

function CommitmentDetails({ row }: Readonly<{ row: CommitmentView }>) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-x-4 gap-y-0.5 text-[11px]">
      <div className="col-span-full"><Detail label="ID" value={row.id} mono /></div>
      <Detail label="Purchase line" value={row.description} />
      <Detail label="Meter" value={row.skuMeter} mono />
      <Detail label="Term" value={row.offer === null ? '' : commitmentOptionLabel(row.offer)} />
      <Detail label="Billed from" value={minuteLabel(row.billedFrom)} />
      <Detail label="Billed until" value={minuteLabel(row.endsAt)} />
      <Detail label="Account ID" value={row.accountId} mono />
      <Detail label="Provider" value={row.provider} />
      <Detail label="Used" value={formatDollars(row.usedCost)} />
      <Detail label="Unused" value={formatDollars(row.unusedCost)} />
      <Detail label="Covered usage, on demand" value={formatDollars(row.coveredOnDemandCost)} />
    </div>
  );
}

/** Why the list shows no row. With no commitment to filter (`listed` is 0),
 *  no filter is the reason: the used and unused lines carry no
 *  CommitmentDiscountId to list them under. */
function listEmptyMessage(listed: number, unusedOnly: boolean, hideEnded: boolean): string {
  if (listed === 0 || (!unusedOnly && !hideEnded)) return 'No line in this period names its commitment.';
  if (unusedOnly) return hideEnded ? 'No commitment still running was left unused.' : 'No commitment was left unused.';
  return 'Every commitment listed has ended.';
}

function ErrorBox({ message }: Readonly<{ message: string }>) {
  return (
    <div role="alert" className="break-words rounded-lg border border-negative bg-negative-muted px-4 py-3 text-sm text-negative">
      {message}
    </div>
  );
}

function hasActivity(totals: CommitmentTotals): boolean {
  return totals.usedCost !== 0 || totals.unusedCost !== 0;
}

/** What the page says in place of figures that are all zero. By the hour the
 *  figures are the hourly files', which hold fewer days and providers than
 *  the daily ones: nothing in them does not say the period has no commitment. */
function EmptyPeriod({ hourly }: Readonly<{ hourly: boolean }>) {
  return (
    <div className="rounded-xl border border-border bg-bg-secondary/50 p-12 text-center">
      <p className="text-sm font-medium text-text-primary">
        {hourly ? 'No commitments by the hour in this period' : 'No commitments in this period'}
      </p>
      <p className="mx-auto mt-1 max-w-xl text-xs text-text-secondary">
        {hourly
          ? 'The hourly files hold no usage of these days that a reservation or a savings plan priced, and no unused commitment. They keep only the most recent days, for the providers that sync them: Daily reads every day synced.'
          : 'No usage here was priced by a reservation or a savings plan, and no commitment was left unused. Findings lists the commitments Cost Optimization Hub recommends buying.'}
      </p>
    </div>
  );
}

/** The group-by the coverage table opens on: the service, where a
 *  commitment's reach is easiest to read, else the first dimension. */
function defaultGroupBy(dimensions: readonly Dimension[]): DimensionId | null {
  const ids = dimensions.map(getDimensionId);
  return ids.find(id => id === 'service') ?? ids[0] ?? null;
}

function hasFilter(filters: FilterMap): boolean {
  return Object.values(filters).some(values => values !== undefined && values.length > 0);
}

/** The filters by value, '' for none: the same dimensions and values give the
 *  same key, in whatever order they were picked or ticked. */
function filterKeyOf(filters: FilterMap): string {
  const active: [id: string, values: string[]][] = [];
  for (const [id, values] of Object.entries(filters)) {
    if (values !== undefined && values.length > 0) active.push([id, [...values].sort((a, b) => a.localeCompare(b))]);
  }
  if (active.length === 0) return '';
  active.sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(active);
}

/** What the filters keep, for the line under them: the eligible usage and
 *  its covered share once the filtered series is in. */
function filteredUsageSummary(usage: CommitmentUsageResult | null): string {
  if (usage === null) return '';
  const eligible = usage.totals.coveredOnDemandCost + usage.totals.uncoveredOnDemandCost;
  return ` ${formatDollars(eligible)} of eligible usage matches, ${rate(usageCoverage(usage.totals))} of it covered.`;
}

/** The usage chart's card while its filtered series is not in: loading, or
 *  failed with `error`. */
function UsageChartPending({ error }: Readonly<{ error: string | null }>) {
  return (
    <section aria-label={COVERAGE_CHART_TITLE} aria-busy={error === null} className="flex flex-col rounded-xl border border-border bg-bg-secondary/50 px-5 py-4">
      <h3 className="mb-3 text-sm font-medium text-text-secondary">{COVERAGE_CHART_TITLE}</h3>
      {error === null ? <CoinRainLoader height={220} count={6} /> : <ErrorBox message={error} />}
    </section>
  );
}

/** The filtered usage a settled query holds, null while it has none. */
function settledUsage(query: QueryState<CommitmentUsageResult | null>): CommitmentUsageResult | null {
  return query.status === 'success' ? query.data : null;
}

export function Commitments() {
  const api = useCostApi();
  const { lagDays, dateRange, setDateRange } = useViewDateRange();
  const [granularity, setGranularity] = useState<Granularity>('daily');
  const [pickedGroupBy, setPickedGroupBy] = useState<DimensionId | null>(null);
  // Filters on the usage: the eligible usage chart and the coverage split.
  const [filters, setFilters] = useState<FilterMap>({});
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [hideEnded, setHideEnded] = useState(false);
  const [coverageSorting, setCoverageSorting] = useState<SortingState>([{ id: 'eligible', desc: true }]);
  const [commitmentSorting, setCommitmentSorting] = useState<SortingState>([{ id: 'unused', desc: true }]);

  const dimensionsQuery = useQuery(() => api.getDimensions(), [api], { urgent: true });
  const configQuery = useQuery(() => api.getConfig(), [api]);
  const dimensions = useMemo(
    // Coverage is of usage: a resource is its own group, and the provider is
    // the scope the eligible usage is already worked out in.
    () => (dimensionsQuery.status === 'success' ? dimensionsQuery.data.filter(d => !['resource_id', 'provider'].includes(getDimensionId(d))) : []),
    [dimensionsQuery],
  );
  const groupBy = pickedGroupBy !== null && dimensions.some(d => getDimensionId(d) === pickedGroupBy)
    ? pickedGroupBy
    : defaultGroupBy(dimensions);

  // The filters by value: the object is new on every change, also one that
  // leaves the same filters.
  const filterKey = filterKeyOf(filters);
  const filtered = filterKey !== '';

  // A new range makes the queries of the old one useless: stop them. Keyed on
  // the range's days, as the queries are: a cancel they don't refetch after
  // (the same preset picked again, a new bucket over the same days, which the
  // coverage and the list don't read) would only spend useQuery's two retries,
  // and a third leaves "Query cancelled" on the page. New filters do the same
  // to the coverage split and the filtered series of the old ones, raw scans
  // both. The overview, which no filter refetches, is never out then: the
  // filters are only on the page once it is in.
  const firstRangeRef = useRef(true);
  useEffect(() => {
    if (firstRangeRef.current) {
      firstRangeRef.current = false;
      return;
    }
    api.cancelPendingQueries().catch(() => undefined);
  }, [dateRange.start, dateRange.end, filterKey, api]);

  const overviewQuery = useQuery(
    () => api.queryCommitments({ dateRange: { start: dateRange.start, end: dateRange.end }, granularity, origin: 'commitments:overview' }),
    [dateRange.start, dateRange.end, granularity, api],
  );
  const coverageQuery = useQuery(
    () => (groupBy === null
      ? Promise.resolve(null)
      : api.queryCommitmentCoverage({
        dateRange: { start: dateRange.start, end: dateRange.end },
        groupBy,
        filters: filtered ? filters : undefined,
        origin: `commitments:coverage:${groupBy}`,
      })),
    [dateRange.start, dateRange.end, groupBy, filterKey, api],
  );
  // With no filter the usage chart is drawn from the overview, which reads
  // the same usage in its one pass.
  const usageQuery = useQuery(
    () => (filtered
      ? api.queryCommitmentUsage({ dateRange: { start: dateRange.start, end: dateRange.end }, granularity, filters, origin: 'commitments:usage' })
      : Promise.resolve(null)),
    [dateRange.start, dateRange.end, granularity, filterKey, api],
  );
  const usage = filtered ? settledUsage(usageQuery) : null;

  const getFilterValues = useCallback(
    // A dimension's values are its entities with eligible usage, under the
    // other filters: the coverage split by it, each with that usage.
    async (dimensionId: DimensionId, current: FilterMap) => {
      const split = await api.queryCommitmentCoverage({
        dateRange: { start: dateRange.start, end: dateRange.end },
        groupBy: dimensionId,
        filters: hasFilter(current) ? current : undefined,
        origin: `commitments:filter:${dimensionId}`,
      });
      return split.rows
        // An account with a blank name: '' would filter on usage with no account.
        .filter(row => row.entity !== '' || filtersEmptyGroup(dimensionId))
        .map(row => ({
          value: row.entity,
          label: row.entity === '' ? EMPTY_VALUE_LABEL : row.entity,
          count: row.coveredOnDemandCost + row.uncoveredOnDemandCost,
        }));
    },
    [api, dateRange.start, dateRange.end],
  );

  const overview = overviewQuery.status === 'success' ? overviewQuery.data : null;
  const typeSeries = useMemo(
    () => (overview === null ? [] : overview.byType.map(t => ({ name: t.type, cost: t.usedCost + t.unusedCost }))),
    [overview],
  );
  const typeColor = useSeriesColors(typeSeries);
  const charts = useMemo(
    () => (overview === null ? null : buildCharts(overview, usage, typeColor, { start: dateRange.start, end: dateRange.end }, granularity)),
    [overview, usage, typeColor, dateRange.start, dateRange.end, granularity],
  );
  const commitments = useMemo(
    () => (overview === null ? [] : overview.commitments.map(row => toCommitmentView(row, overview.dateRange.end))),
    [overview],
  );
  const shownCommitments = useMemo(
    () => commitments.filter(c => (!unusedOnly || hasUnused(c)) && (!hideEnded || !c.ended)),
    [commitments, unusedOnly, hideEnded],
  );
  const unusedCount = useMemo(() => commitments.filter(hasUnused).length, [commitments]);
  const ended = useMemo(() => {
    const rows = commitments.filter(c => c.ended);
    return { count: rows.length, unused: rows.reduce((sum, c) => sum + c.unusedCost, 0), listedUnused: commitments.reduce((sum, c) => sum + c.unusedCost, 0) };
  }, [commitments]);
  const listFiltered = unusedOnly || hideEnded;
  // The list is capped with the most unused first: when even its last row has
  // an unused part, the commitments past the cap may have one too.
  const listCapped = overview !== null && overview.commitmentCount > overview.commitments.length;
  const lastListed = commitments.at(-1);
  const unusedCountCapped = listCapped && lastListed !== undefined && hasUnused(lastListed);

  const groupLabel = dimensions.find(d => getDimensionId(d) === groupBy)?.label ?? 'Group';
  const coverageCols = useMemo(() => coverageColumns(groupLabel, groupBy), [groupLabel, groupBy]);
  const addCoverageFilter = useCallback((_row: CoverageView, columnId: string, value: unknown) => {
    if (columnId !== ENTITY_COLUMN || groupBy === null || typeof value !== 'string') return;
    const picked = asTagValue(value);
    setFilters((prev) => {
      const values = prev[groupBy] ?? [];
      return values.includes(picked) ? prev : { ...prev, [groupBy]: [...values, picked] };
    });
  }, [groupBy]);
  const coverageRows = useMemo(
    () => (coverageQuery.status === 'success' && coverageQuery.data !== null ? coverageQuery.data.rows.map(toCoverageView) : []),
    [coverageQuery],
  );
  const coverageCount = coverageQuery.status === 'success' && coverageQuery.data !== null ? coverageQuery.data.entityCount : coverageRows.length;
  const renderCommitment = useCallback((row: CommitmentView) => <CommitmentDetails row={row} />, []);

  const hasGcp = configQuery.status === 'success' && configQuery.data.providers.some(p => p.type === 'gcp');
  const rangeTag = `${dateRange.start}-${dateRange.end}`;

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-base font-medium text-text-secondary">Commitments</h1>
          <p className="mt-1 text-xs text-text-muted">What your reservations and savings plans cover, what they save, and what goes unused.</p>
        </div>
        <DateRangePicker
          value={dateRange}
          granularity={granularity}
          onChange={(range, g) => { setDateRange(range); setGranularity(g); }}
          lagDays={lagDays}
        />
      </div>

      {hasGcp && (
        <p className="rounded-lg border border-border bg-bg-secondary/50 px-4 py-2 text-xs text-text-secondary">
          Google Cloud reports committed use discounts as credits rather than commitment lines, so this page does not count them yet.
        </p>
      )}

      {overviewQuery.status === 'loading' && <CoinRainLoader height={420} count={10} />}
      {overviewQuery.status === 'error' && <ErrorBox message={overviewQuery.error.message} />}

      {overview !== null && !hasActivity(overview.totals) && <EmptyPeriod hourly={granularity === 'hourly'} />}

      {overview !== null && charts !== null && hasActivity(overview.totals) && (
        <>
          <Tiles totals={overview.totals} unusedCount={unusedCount} unusedCountCapped={unusedCountCapped} />
          <TypeTable types={overview.byType} />

          <div className="flex flex-col gap-1.5">
            <div role="group" aria-labelledby="commitments-filters-label" className="flex flex-wrap items-center gap-3">
              <span id="commitments-filters-label" className="text-xs font-medium text-text-secondary">Filter usage</span>
              <FilterBar dimensions={dimensions} filters={filters} onFilterChange={setFilters} getFilterValues={getFilterValues} />
            </div>
            {filtered && (
              <p className="text-xs text-text-muted">
                The eligible usage chart and the coverage table show the usage these filters keep.{filteredUsageSummary(usage)}
                {' '}Commitment cost, the figures above and the list of commitments stay whole: unused commitment is not usage, so no filter can place it.
              </p>
            )}
          </div>

          {/* A week by the hour is 168 bars: side by side each chart would give them two pixels. */}
          <div className={`grid grid-cols-1 gap-4 ${granularity === 'hourly' ? '' : 'xl:grid-cols-2'}`}>
            {filtered && usage === null
              ? <UsageChartPending error={usageQuery.status === 'error' ? usageQuery.error.message : null} />
              : <SegmentBarChart title={COVERAGE_CHART_TITLE} series={charts.coverageSeries} bars={charts.coverageBars} granularity={granularity} />}
            <SegmentBarChart title="Commitment cost" series={USE_SERIES} bars={charts.useBars} granularity={granularity} />
          </div>

          <section aria-labelledby="commitments-coverage-heading" className="rounded-xl border border-border bg-bg-secondary/30">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div>
                <h2 id="commitments-coverage-heading" className="text-sm font-medium text-text-primary">Coverage by {groupLabel.toLowerCase()}</h2>
                <p className="text-xs text-text-muted">
                  Where the eligible usage ran, and how much of it a commitment covered. A name filters the usage to it.
                  {coverageCount > coverageRows.length && ` The ${coverageRows.length.toLocaleString()} with the most eligible usage, of ${coverageCount.toLocaleString()}.`}
                </p>
              </div>
              {groupBy !== null && (
                <DimensionSelector dimensions={dimensions} selected={groupBy} onSelect={(id) => { setPickedGroupBy(asDimensionId(id)); }} />
              )}
            </div>
            <div className="border-t border-border px-4 py-3">
              <DataTable<CoverageView>
                data={coverageRows}
                columns={coverageCols}
                sorting={coverageSorting}
                onSortingChange={setCoverageSorting}
                onCellClick={addCoverageFilter}
                loading={coverageQuery.status === 'loading' || coverageQuery.status === 'idle'}
                error={coverageQuery.status === 'error' ? coverageQuery.error.message : null}
                emptyMessage={filtered ? 'No eligible usage matches these filters.' : 'No eligible usage in this period.'}
                height={320}
                fitRows
                totalRows={coverageCount}
                csvFilename={`costgoblin-commitment-coverage-${groupBy ?? 'group'}-${rangeTag}`}
              />
            </div>
          </section>

          <section aria-labelledby="commitments-list-heading" className="rounded-xl border border-border bg-bg-secondary/30">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div>
                <h2 id="commitments-list-heading" className="text-sm font-medium text-text-primary">
                  {overview.commitmentCount.toLocaleString()} commitment{overview.commitmentCount === 1 ? '' : 's'}
                </h2>
                <p className="text-xs text-text-muted">
                  {listCapped
                    ? `The ${overview.commitments.length.toLocaleString()} with the most unused cost. Cost is amortized over the period.`
                    : 'Cost is amortized over the period.'}
                  {ended.count > 0 && ` ${ended.count.toLocaleString()} of them ended in the period, with ${formatDollars(ended.unused)} of the ${formatDollars(ended.listedUnused)} unused cost listed.`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                <label className="flex items-center gap-2 text-xs text-text-secondary">
                  <input type="checkbox" checked={hideEnded} onChange={(e) => { setHideEnded(e.target.checked); }} className="accent-accent" />
                  <span>Hide ended</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-text-secondary">
                  <input type="checkbox" checked={unusedOnly} onChange={(e) => { setUnusedOnly(e.target.checked); }} className="accent-accent" />
                  <span>Only those with unused cost</span>
                </label>
              </div>
            </div>
            <div className="border-t border-border px-4 py-3">
              <DataTable<CommitmentView>
                // A filter swaps the rows under the table: a row left open
                // would open whichever commitment takes its place.
                key={`${unusedOnly ? 'unused' : 'all'}-${hideEnded ? 'running' : 'any'}`}
                data={shownCommitments}
                columns={COMMITMENT_COLUMNS}
                sorting={commitmentSorting}
                onSortingChange={setCommitmentSorting}
                renderExpandedRow={renderCommitment}
                emptyMessage={listEmptyMessage(commitments.length, unusedOnly, hideEnded)}
                totalRows={listFiltered ? undefined : overview.commitmentCount}
                height={420}
                fitRows
                csvFilename={`costgoblin-commitments-${rangeTag}`}
              />
            </div>
          </section>

          <details className="rounded-xl border border-border bg-bg-secondary/30 px-5 py-3 text-xs text-text-secondary">
            <summary className="cursor-pointer text-sm font-medium text-text-primary">How these figures are worked out</summary>
            <dl className="mt-3 grid grid-cols-1 gap-x-8 gap-y-2 lg:grid-cols-2">
              <div>
                <dt className="font-medium text-text-primary">Cost, used and unused</dt>
                <dd>The amortized cost (EffectiveCost) of each commitment: upfront and recurring fees spread over its term, split into the part that paid for usage and the part nothing used.</dd>
              </div>
              <div>
                <dt className="font-medium text-text-primary">Unused, by day</dt>
                <dd>A reservation&apos;s unused cost is billed once a month, and until the month closes that line also holds the days still to come. Each day here gets its share of the fee less what the commitment paid for usage that day, up to the last full day usage is in for.</dd>
              </div>
              <div>
                <dt className="font-medium text-text-primary">By the hour</dt>
                <dd>Hourly reads the charts, and the figures above them, from the hourly files: the days of the period those files hold, for the providers that sync them. An hour&apos;s unused cost is its day&apos;s, put on the hours the commitment sat idle: the fee of the hour less what it paid for usage in it. The list and the coverage split stay by the day, on the daily files.</dd>
              </div>
              <div>
                <dt className="font-medium text-text-primary">Ended, and the term</dt>
                <dd>A billing export has no end date for a commitment still running. It shows one that has ended: its recurring fee stops, to the minute, while other commitments are billed on. That is an expiry, an exchange or a sale. The term and payment option are read from the price of the fee, and &quot;Billed from&quot; is the fee&apos;s first minute when the months read hold it.</dd>
              </div>
              <div>
                <dt className="font-medium text-text-primary">On-demand cost</dt>
                <dd>What the same usage costs without a commitment, at your negotiated rates (ContractedCost), not at public list prices.</dd>
              </div>
              <div>
                <dt className="font-medium text-text-primary">Eligible usage</dt>
                <dd>Usage a commitment covered, plus on-demand usage of the same service, operation and pricing unit as usage one covered in the period. Spot usage is left out.</dd>
              </div>
              <div>
                <dt className="font-medium text-text-primary">Filters</dt>
                <dd>A filter keeps the usage it matches, covered and on demand, in the eligible usage chart and the coverage table. Which usage is eligible is still decided over every commitment of the period, so a filter changes no coverage. Commitment cost and unused cost are never filtered: an unused commitment is not usage.</dd>
              </div>
              <div>
                <dt className="font-medium text-text-primary">Coverage and utilization</dt>
                <dd>Coverage is the covered share of eligible usage. Utilization is the used share of commitment cost.</dd>
              </div>
              <div>
                <dt className="font-medium text-text-primary">Net savings</dt>
                <dd>The on-demand cost of the covered usage, less the whole commitment cost, unused part included.</dd>
              </div>
              <div>
                <dt className="font-medium text-text-primary">Effective savings rate</dt>
                <dd>Net savings over the on-demand cost of all eligible usage: how far below on-demand rates you bought it, the part left on demand counted.</dd>
              </div>
            </dl>
          </details>
        </>
      )}
    </div>
  );
}
