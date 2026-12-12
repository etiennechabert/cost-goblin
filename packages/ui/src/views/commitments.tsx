import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import type {
  CommitmentCoverageRow,
  CommitmentRow,
  CommitmentSeriesPoint,
  CommitmentTotals,
  CommitmentTypeTotals,
  CommitmentsResult,
  DateString,
  Dimension,
  DimensionId,
  FilterMap,
  SavingsPlanKind,
  SpotUsage,
} from '@costgoblin/core/browser';
import {
  EMPTY_COMMITMENT_TOTALS,
  NO_SPOT_USAGE,
  SAVINGS_PLAN_KINDS,
  UNUSED_COST_FLOOR,
  asDateString,
  asDimensionId,
  asTagValue,
  commitmentMetrics,
  commitmentOptionLabel,
  isQueryCancelled,
} from '@costgoblin/core/browser';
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
import { DateRangePicker, switchGranularity } from '../components/date-range-picker.js';
import { useHourlyRetentionDays } from '../hooks/use-hourly-configured.js';
import { daysAgo } from '../lib/dates.js';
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
  return row.unusedCost >= UNUSED_COST_FLOOR;
}

/** Whether the ended commitments' unused cost is a part of the total shown.
 *  It is read from the daily files; by the hour the total is of the hourly
 *  files, which can hold fewer days of the range. The two are of the same
 *  days when the daily files give the same total, to within half a percent. */
function endedIsPartOf(totals: CommitmentTotals, ended: CommitmentsResult['endedUnused'], hourly: boolean): boolean {
  if (!hourly) return true;
  return Math.abs(ended.ofCost - totals.unusedCost) <= Math.max(0.01, totals.unusedCost * 0.005);
}

/** Where the unused cost sits. An export that writes CommitmentDiscountStatus
 *  without CommitmentDiscountId has unused cost and no commitment to list. */
function unusedDetail(totals: CommitmentTotals, unusedCount: number, capped: boolean, ended: CommitmentsResult['endedUnused'], hourly: boolean): string {
  // An ended commitment's unused cost is of the period, and nothing to act on
  // now: the tile says how much of the figure that is.
  if (ended.count > 0 && endedIsPartOf(totals, ended, hourly)) {
    const onEnded = Math.min(ended.cost, totals.unusedCost);
    return `${formatDollars(totals.unusedCost - onEnded)} on commitments still running, ${formatDollars(onEnded)} on ${ended.count.toLocaleString()} that ended`;
  }
  if (unusedCount > 0) {
    const across = `Across ${unusedCount.toLocaleString()}${capped ? '+' : ''} commitment${unusedCount === 1 ? '' : 's'}`;
    return ended.count > 0 ? `${across}, ${ended.count.toLocaleString()} of them ended` : across;
  }
  if (hasUnused(totals)) return 'On lines that name no commitment';
  // On-demand usage alone, of a kind a commitment covers outside the filters:
  // no commitment is in these figures to have been used in full.
  return totals.usedCost === 0 && totals.coveredOnDemandCost === 0 ? 'No commitment paid for this usage' : 'Every commitment was used in full';
}

function hasSpot(spot: SpotUsage): boolean {
  return spot.cost !== 0 || spot.onDemandCost !== 0;
}

/** What the spot tile says under its amount: how far under the on-demand
 *  price the usage ran, when its lines list one above what they cost. */
function spotDetail(spot: SpotUsage): string {
  const apart = 'No commitment can cover it, so it is in no other figure here.';
  if (spot.onDemandCost <= spot.cost || spot.onDemandCost <= 0) return apart;
  return `${formatShare(1 - spot.cost / spot.onDemandCost)} under its on-demand price of ${formatDollars(spot.onDemandCost)}. ${apart}`;
}

interface TilesProps {
  readonly totals: CommitmentTotals;
  readonly spot: SpotUsage;
  readonly unusedCount: number;
  readonly unusedCountCapped: boolean;
  readonly endedUnused: CommitmentsResult['endedUnused'];
  readonly hourly: boolean;
}

function Tiles({ totals, spot, unusedCount, unusedCountCapped, endedUnused, hourly }: Readonly<TilesProps>) {
  const m = commitmentMetrics(totals);
  // The spot tile is there only for usage that has some: five tiles in a row
  // without it, two rows of three with it.
  const withSpot = hasSpot(spot);
  return (
    <div className={`grid grid-cols-2 gap-4 ${withSpot ? 'lg:grid-cols-3' : 'lg:grid-cols-5'}`}>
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
        detail={unusedDetail(totals, unusedCount, unusedCountCapped, endedUnused, hourly)}
        tone={hasUnused(totals) ? 'negative' : undefined}
      />
      {withSpot && <Tile label="Spot usage" value={formatDollars(spot.cost)} detail={spotDetail(spot)} />}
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
// No commitment type can be named this: the key of the spot series.
const SPOT_KEY = 'spot-usage';
const SPOT_COLOR = 'var(--color-warning)';

interface Charts {
  readonly coverageTitle: string;
  readonly coverageSeries: readonly SegmentSeries[];
  readonly coverageBars: readonly SegmentBar[];
  readonly useBars: readonly SegmentBar[];
}

const USE_SERIES: readonly SegmentSeries[] = [
  { key: 'used', label: 'Used', color: 'var(--color-accent)' },
  { key: 'unused', label: 'Unused', color: 'var(--color-negative)' },
];

function emptyPoint(date: string): CommitmentSeriesPoint {
  return { date: asDateString(date), ...EMPTY_COMMITMENT_TOTALS, spot: NO_SPOT_USAGE, coveredByType: {} };
}

function buildCharts(
  result: CommitmentsResult,
  typeColor: SeriesColors,
  range: { readonly start: string; readonly end: string },
  granularity: Granularity,
): Charts {
  // The types are series like any dashboard's, colored by name; the on-demand
  // part and the used/unused split are roles, with a color for what they mean.
  const coverageSeries: SegmentSeries[] = [
    ...result.byType.map((t): SegmentSeries => ({ key: t.type, label: `Covered: ${t.type}`, color: typeColor(t.type) })),
    { key: ON_DEMAND_KEY, label: 'On demand', color: ON_DEMAND_COLOR },
  ];
  // Spot usage is drawn at its on-demand list price, the scale of the bars
  // beside it: at what it cost, the same hours would look like fewer. It is
  // a series only where the range has some.
  const withSpot = hasSpot(result.spot);
  if (withSpot) coverageSeries.push({ key: SPOT_KEY, label: 'Spot, at list price', color: SPOT_COLOR });
  // The result has no point for a day, week or month with nothing in it. The
  // bars sit side by side under an axis labelled at its two ends only, so
  // each bucket of the range gets one, as on the dashboards' bar chart. Hours
  // are left as read, as on the cost pages: the hourly files have usage in
  // every hour they hold.
  const points = fillRangeBuckets(result.series, range, granularity, emptyPoint);
  const coverageBars = points.map((p): SegmentBar => ({
    date: p.date,
    values: { ...p.coveredByType, [ON_DEMAND_KEY]: p.uncoveredOnDemandCost, ...(withSpot ? { [SPOT_KEY]: p.spot.onDemandCost } : {}) },
    note: `Coverage ${rate(commitmentMetrics(p).coverage)}`,
  }));
  const useBars = points.map((p): SegmentBar => ({
    date: p.date,
    values: { used: p.usedCost, unused: p.unusedCost },
    note: `Utilization ${rate(commitmentMetrics(p).utilization)}`,
  }));
  const coverageTitle = withSpot ? 'Eligible usage and spot, at on-demand cost' : 'Eligible usage, at on-demand cost';
  return { coverageTitle, coverageSeries, coverageBars, useBars };
}

interface CoverageView {
  readonly entity: string;
  readonly eligible: number;
  readonly covered: number;
  readonly onDemand: number;
  readonly coverage: number | null;
  readonly savings: number;
  readonly spot: number;
}

function toCoverageView(row: CommitmentCoverageRow): CoverageView {
  const eligible = row.coveredOnDemandCost + row.uncoveredOnDemandCost;
  return {
    entity: row.entity,
    eligible,
    covered: row.coveredOnDemandCost,
    onDemand: row.uncoveredOnDemandCost,
    coverage: commitmentMetrics({ ...row, unusedCost: EMPTY_COMMITMENT_TOTALS.unusedCost }).coverage,
    savings: row.coveredOnDemandCost - row.usedCost,
    spot: row.spotCost,
  };
}

function dollarsCell(v: unknown): string {
  return typeof v === 'number' ? formatDollars(v) : '';
}

function rateCell(v: unknown): string {
  return typeof v === 'number' ? formatShare(v) : NO_RATE;
}

const ENTITY_COLUMN = 'entity';
const SPOT_COLUMN = 'spot';
const DEFAULT_COVERAGE_SORTING: SortingState = [{ id: 'eligible', desc: true }];

function coverageColumns(dimensionLabel: string, dimensionId: DimensionId | null, withSpot: boolean): readonly TableColumn<CoverageView>[] {
  // What the spot usage cost, beside the columns it is in none of. Shown
  // only when a row has some.
  const spot: readonly TableColumn<CoverageView>[] = withSpot
    ? [{ id: SPOT_COLUMN, header: 'Spot cost', align: 'right', mono: true, accessorFn: r => r.spot, cell: dollarsCell }]
    : [];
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
    ...spot,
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

/** How many of the commitments listed ended in the period, and whether the list shows them. */
function endedSummary(count: number, shown: boolean): string {
  const n = count.toLocaleString();
  if (shown) return `${n} of them ended in the period`;
  return count === 1 ? '1 that ended in the period is hidden' : `${n} that ended in the period are hidden`;
}

/** Why the list shows no row. With no commitment to filter (`listed` is 0),
 *  neither box is the reason: the used and unused lines carry no
 *  CommitmentDiscountId to list them under. Unless no commitment paid for the
 *  usage the usage filters keep (`unpaid`): then there is none to name. */
function listEmptyMessage(listed: number, unusedOnly: boolean, showEnded: boolean, unpaid: boolean): string {
  if (listed === 0 && unpaid) return 'No commitment paid for the usage these filters keep.';
  if (listed === 0 || (!unusedOnly && showEnded)) return 'No line in this period names its commitment.';
  if (unusedOnly) return showEnded ? 'No commitment was left unused.' : 'No commitment still running was left unused.';
  return 'Every commitment listed has ended. Tick "Show ended" to see them.';
}

function ErrorBox({ message }: Readonly<{ message: string }>) {
  return (
    <div role="alert" className="break-words rounded-lg border border-negative bg-negative-muted px-4 py-3 text-sm text-negative">
      {message}
    </div>
  );
}

/** Whether the totals hold anything to show. Under a filter that can be
 *  on-demand usage alone: an account whose instance hours no commitment paid
 *  for, of a kind one covers elsewhere. */
function hasActivity(totals: CommitmentTotals): boolean {
  return totals.usedCost !== 0 || totals.unusedCost !== 0 || totals.coveredOnDemandCost !== 0 || totals.uncoveredOnDemandCost !== 0;
}

/** Whether an answer has figures to show. Spot usage alone is some under a
 *  filter (an account that runs on spot, of a workspace with commitments).
 *  With no filter it is a period with no commitment, which the page says. */
function hasFigures(data: CommitmentsResult, filtered: boolean): boolean {
  return hasActivity(data.totals) || (filtered && hasSpot(data.spot));
}

/** What the page says in place of figures that are all zero. By the hour the
 *  figures are the hourly files', which hold fewer days and providers than
 *  the daily ones: nothing in them does not say the period has no commitment. */
function EmptyPeriod({ hourly, filtered }: Readonly<{ hourly: boolean; filtered: boolean }>) {
  if (filtered) {
    return (
      <div className="rounded-xl border border-border bg-bg-secondary/50 p-12 text-center">
        <p className="text-sm font-medium text-text-primary">No commitment usage matches these filters</p>
        <p className="mx-auto mt-1 max-w-xl text-xs text-text-secondary">
          Nothing a commitment paid for, no on-demand usage of a kind one covers and no spot usage matches{hourly ? ' in the hourly files' : ''}. Change or clear a filter above.
        </p>
      </div>
    );
  }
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

/** The dimension that filters by service name, which the savings plan filters
 *  set: the built-in reading the `service` column. */
function serviceDimensionId(dimensions: readonly Dimension[]): DimensionId | null {
  const service = dimensions.find(d => 'field' in d && d.field === 'service');
  return service === undefined ? null : getDimensionId(service);
}

/** A savings plan filter being worked out, or why it set nothing. */
type PlanFilterState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly kind: SavingsPlanKind }
  | { readonly status: 'empty'; readonly kind: SavingsPlanKind }
  | { readonly status: 'error'; readonly kind: SavingsPlanKind; readonly message: string };

function planLabel(kind: SavingsPlanKind): string {
  return SAVINGS_PLAN_KINDS.find(k => k.kind === kind)?.label ?? kind;
}

function planFilterMessage(state: PlanFilterState): string | null {
  if (state.status === 'empty') return `No eligible usage of a service a ${planLabel(state.kind)} savings plan covers in this period.`;
  if (state.status === 'error') return `The ${planLabel(state.kind)} filter could not be worked out: ${state.message}`;
  return null;
}

interface UsageFiltersProps {
  readonly dimensions: Dimension[];
  readonly filters: FilterMap;
  readonly onFilterChange: (filters: FilterMap) => void;
  readonly getFilterValues: (dimensionId: DimensionId, current: FilterMap) => Promise<{ value: string; label: string; count: number }[]>;
  /** Null where no dimension filters by service: the plan filters set it. */
  readonly onPlan: ((kind: SavingsPlanKind) => void) | null;
  readonly plan: PlanFilterState;
  /** The plan whose services the service filter holds as it set them. */
  readonly activePlan: SavingsPlanKind | null;
}

/** A small spinner in the text colour. With reduced motion it stands still,
 *  beside words that say what is being read. */
const SPINNER = 'inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-current/30 border-t-current motion-reduce:animate-none';

function UsageFilters({ dimensions, filters, onFilterChange, getFilterValues, onPlan, plan, activePlan }: Readonly<UsageFiltersProps>) {
  const message = planFilterMessage(plan);
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-xs font-medium text-text-secondary">Filter usage</legend>
      {onPlan !== null && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
          <span id="commitments-plan-filters">Covered by a savings plan:</span>
          <div role="toolbar" aria-labelledby="commitments-plan-filters" className="flex items-center gap-1 rounded-lg border border-border p-0.5">
            {SAVINGS_PLAN_KINDS.map(({ kind, label }) => {
              // The services are being worked out for this one.
              const working = plan.status === 'loading' && plan.kind === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={activePlan === kind}
                  aria-busy={working}
                  // The one being worked out keeps the focus its press gave
                  // it, which a disabled button loses: it is marked disabled
                  // and ignores a second press until its services are in.
                  aria-disabled={working}
                  disabled={plan.status === 'loading' && !working}
                  onClick={() => { if (!working) onPlan(kind); }}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${activePlan === kind ? 'bg-accent text-bg-primary' : 'text-text-secondary hover:text-text-primary'} ${working ? 'text-text-primary' : ''}`}
                >
                  {working && <span aria-hidden="true" className={SPINNER} />}
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
          {message !== null && <output className="text-text-muted">{message}</output>}
        </div>
      )}
      <FilterBar dimensions={dimensions} filters={filters} onFilterChange={onFilterChange} getFilterValues={getFilterValues} />
      {hasFilter(filters) && (
        <p className="text-xs text-text-muted">
          Every figure below is of the usage these filters keep. Unused cost and utilization are then estimates: a bill does not say which usage an idle commitment was bought for, so each commitment&apos;s unused cost is split by the share of its use that matches. The commitments listed are those with such a share, each with its whole figures.
          {' '}For the coverage and utilization AWS itself reports per savings plan type, see <a href={AUTOPILOT_URL} target="_blank" rel="noopener noreferrer" className={LINK}>SP Autopilot</a>.
        </p>
      )}
    </fieldset>
  );
}

/** Commitments are bought and used by the hour, and a day's bar hides the
 *  hours usage rose above them: a badge beside the granularity toggle says so
 *  while the page is by the day or coarser, and switches as the toggle's
 *  Hourly does. `onSwitch` is null where no provider syncs the hourly files. */
function HourlyNudge({ onSwitch }: Readonly<{ onSwitch: (() => void) | null }>) {
  const pill = 'flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs';
  return (
    <div role="note" aria-label="Hourly view">
      {onSwitch === null ? (
        <span className={`${pill} border-border text-text-muted`}>
          Hourly data shows usage against commitments hour by hour. Add it in Settings, Data & Sync.
        </span>
      ) : (
        <button type="button" onClick={onSwitch} className={`${pill} border-accent/50 bg-accent/10 font-medium text-accent`}>
          <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Try hourly: usage vs commitments, hour by hour</span>
          <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

const LINK = 'text-accent underline underline-offset-2';
const AUTOPILOT_URL = 'https://github.com/etiennechabert/terraform-aws-sp-autopilot';

/** Where to go from reading commitments to buying them. */
function AutopilotPointer() {
  return (
    <aside aria-label="SP Autopilot" className="rounded-xl border border-border bg-bg-secondary/30 px-5 py-3 text-xs text-text-secondary">
      <p className="text-sm font-medium text-text-primary">Buying savings plans without the upkeep</p>
      <p className="mt-1">
        SP Autopilot is an open-source Terraform module by CostGoblin&apos;s author. It buys Compute, Database and SageMaker savings plans in small steps toward the coverage you set, with a review window before each purchase. Its reports take coverage and utilization per plan type from AWS Cost Explorer, where this page can only estimate them from the bill once a filter is on.
        {' '}<a href={AUTOPILOT_URL} target="_blank" rel="noopener noreferrer" className={LINK}>SP Autopilot on GitHub</a>
        {' · '}<a href="https://etiennechabert.github.io/terraform-aws-sp-autopilot/" target="_blank" rel="noopener noreferrer" className={LINK}>Try its simulator</a>
      </p>
    </aside>
  );
}

function Methodology() {
  return (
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
          <dd>Usage a commitment covered, plus on-demand usage of the same service, operation and pricing unit as usage one covered in the period. Spot usage is no part of it.</dd>
        </div>
        <div>
          <dt className="font-medium text-text-primary">Spot usage</dt>
          <dd>Usage billed at the spot market&apos;s price. No commitment can cover it, so it is neither eligible usage nor a gap in coverage, and no rate or saving above counts it. The tile and the table give what it cost. The chart draws it at the public list price (ListCost), the nearest the bill has to its on-demand cost: your negotiated rates are not on a spot line, so against the other bars it reads a little high where you have a discount. It follows the filters like any usage.</dd>
        </div>
        <div>
          <dt className="font-medium text-text-primary">Filters</dt>
          <dd>A filter keeps the usage it matches: its covered and on-demand cost, and the commitment cost that paid for it. Unused commitment is no one&apos;s usage, so each commitment&apos;s unused cost counts by the share of its use that matches, and its utilization is the same under any filter. That is an estimate: the bill does not say which usage an idle commitment was bought for. One that paid for nothing counts whole where its own line matches. Which usage is eligible is still decided over every commitment of the period.</dd>
        </div>
        <div>
          <dt className="font-medium text-text-primary">Savings plan filters</dt>
          <dd>Compute, Database and SageMaker set the service filter to the services such a plan covers: those AWS lists for it, and any a plan of that kind paid for in the period. The plan&apos;s own service is added too, so that a plan left wholly idle keeps its unused cost in the figures. Reservations on those services stay in them.</dd>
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
  );
}

/** An overview with the request it answers: the page keeps the last one on
 *  screen while new filters over the same days are read. */
interface Answer {
  /** The days and bucket asked for. */
  readonly view: string;
  /** `view` and the filters. */
  readonly request: string;
  /** Whether it was read under filters. */
  readonly filtered: boolean;
  readonly data: CommitmentsResult;
}

/** The answer to put on screen. New filters over the same days and bucket:
 *  the figures read under the old ones stay, dimmed (`refreshing`), until the
 *  new ones are in. A new range or bucket clears the page instead: its bars
 *  would not be the old ones'. So does an answer with no figure: there is
 *  nothing to keep, and its "nothing here" would be said, undimmed, of the
 *  filters still being read. The request of the answer shown also keys the
 *  list: its rows change when this does, not when the filters are picked. */
function useShownAnswer(settled: Answer | null, failed: boolean, view: string, request: string): { shown: Answer | null; refreshing: boolean; failed: boolean } {
  const [held, setHeld] = useState<Answer | null>(null);
  useEffect(() => {
    if (settled !== null) setHeld(settled);
  }, [settled]);
  const fresh = settled !== null && settled.request === request ? settled : null;
  const stale = fresh === null && held !== null && held.view === view && hasFigures(held.data, held.filtered) ? held : null;
  const shown = failed ? null : fresh ?? stale;
  return { shown, refreshing: shown !== null && fresh === null, failed };
}

interface PlanFilterInput {
  readonly start: DateString;
  readonly end: DateString;
  /** Null where no dimension filters by service. */
  readonly serviceDimension: DimensionId | null;
  readonly filters: FilterMap;
  readonly filterKey: string;
  readonly setFilters: (update: (prev: FilterMap) => FilterMap) => void;
}

/** The savings plan filters: one sets the service filter to the services such
 *  a plan covers in the period, which the main process works out from the
 *  export. */
function usePlanFilter({ start, end, serviceDimension, filters, filterKey, setFilters }: PlanFilterInput): {
  plan: PlanFilterState;
  activePlan: SavingsPlanKind | null;
  onPlan: ((kind: SavingsPlanKind) => void) | null;
} {
  const api = useCostApi();
  const [plan, setPlan] = useState<PlanFilterState>({ status: 'idle' });
  // The plan filter last applied, with the service filter's key as it left it.
  const [appliedPlan, setAppliedPlan] = useState<{ readonly kind: SavingsPlanKind; readonly services: string } | null>(null);
  const planRequestRef = useRef(0);
  // The filters as of the last render, for a plan's answer to be checked
  // against: the cancel a new filter sends cannot stop an answer already on
  // its way back.
  const filterKeyRef = useRef(filterKey);
  useEffect(() => { filterKeyRef.current = filterKey; }, [filterKey]);
  const applyPlan = useCallback((kind: SavingsPlanKind) => {
    if (serviceDimension === null) return;
    const id = ++planRequestRef.current;
    const asked = filterKeyRef.current;
    setPlan({ status: 'loading', kind });
    api.queryCommitmentCoverage({
      dateRange: { start, end },
      groupBy: serviceDimension,
      plan: kind,
      origin: `commitments:plan:${kind}`,
    }).then(
      (split) => {
        if (id !== planRequestRef.current) return;
        // The filters changed since the click: it is moot, as when the new
        // filter's cancel stops the query, and must not undo that change.
        if (filterKeyRef.current !== asked) {
          setPlan({ status: 'idle' });
          return;
        }
        const services = split.rows.map(row => asTagValue(row.entity)).filter(name => name !== '');
        if (services.length === 0) {
          setPlan({ status: 'empty', kind });
          return;
        }
        setPlan({ status: 'idle' });
        setAppliedPlan({ kind, services: filterKeyOf({ [serviceDimension]: services }) });
        setFilters(prev => ({ ...prev, [serviceDimension]: services }));
      },
      (err: unknown) => {
        if (id !== planRequestRef.current) return;
        // Cancelled by a new range or filter: the click it answered is moot.
        setPlan(isQueryCancelled(err) ? { status: 'idle' } : { status: 'error', kind, message: err instanceof Error ? err.message : String(err) });
      },
    );
  }, [api, start, end, serviceDimension, setFilters]);
  // A new range has other services: what a plan filter said of the old one is
  // moot, and the services it set are no longer those it would set. They stay
  // as a service filter, with no plan marked on.
  useEffect(() => {
    planRequestRef.current += 1;
    setPlan({ status: 'idle' });
    setAppliedPlan(null);
  }, [start, end]);
  if (serviceDimension === null) return { plan, activePlan: null, onPlan: null };
  const serviceFilter = filters[serviceDimension];
  const activePlan = appliedPlan !== null && serviceFilter !== undefined
    && filterKeyOf({ [serviceDimension]: serviceFilter }) === appliedPlan.services
    ? appliedPlan.kind
    : null;
  // The pressed plan is a toggle: pressed again, it takes back the services it set.
  const onPlan = (kind: SavingsPlanKind): void => {
    if (activePlan !== kind) {
      applyPlan(kind);
      return;
    }
    setAppliedPlan(null);
    setFilters(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== serviceDimension)));
  };
  return { plan, activePlan, onPlan };
}

export function Commitments() {
  const api = useCostApi();
  const { lagDays, dateRange, setDateRange } = useViewDateRange();
  const [granularity, setGranularity] = useState<Granularity>('daily');
  const [pickedGroupBy, setPickedGroupBy] = useState<DimensionId | null>(null);
  // Filters on the usage, which every figure of the page is then read under.
  const [filters, setFilters] = useState<FilterMap>({});
  const [unusedOnly, setUnusedOnly] = useState(false);
  // Ended commitments are left out of the list until asked for: nothing can
  // be done about them. Their cost stays in the period's figures.
  const [showEnded, setShowEnded] = useState(false);
  const [coverageSorting, setCoverageSorting] = useState<SortingState>(DEFAULT_COVERAGE_SORTING);
  const [commitmentSorting, setCommitmentSorting] = useState<SortingState>([{ id: 'unused', desc: true }]);

  const hourlyRetentionDays = useHourlyRetentionDays();
  // What the toggle's Hourly does: the same days where the hourly files reach
  // them, the last 7 otherwise.
  const switchToHourly = (): void => {
    setDateRange(switchGranularity(dateRange, granularity, 'hourly', { newestDay: daysAgo(lagDays), hourlyRetentionDays }));
    setGranularity('hourly');
  };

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
  const serviceDimension = useMemo(() => serviceDimensionId(dimensions), [dimensions]);

  // The filters by value: the object is new on every change, also one that
  // leaves the same filters.
  const filterKey = filterKeyOf(filters);
  const filtered = filterKey !== '';
  const view = `${dateRange.start}|${dateRange.end}|${granularity}`;
  const request = `${view}|${filterKey}`;

  // A new range or new filters make the queries of the old ones useless: stop
  // them. Keyed on the range's days and the filters, as the queries are: a
  // cancel they don't refetch after (the same preset picked again, a new
  // bucket over the same days, which the coverage and the list don't read)
  // would only spend useQuery's two retries, and a third leaves "Query
  // cancelled" on the page.
  const firstRangeRef = useRef(true);
  useEffect(() => {
    if (firstRangeRef.current) {
      firstRangeRef.current = false;
      return;
    }
    api.cancelPendingQueries().catch(() => undefined);
  }, [dateRange.start, dateRange.end, filterKey, api]);

  const overviewQuery = useQuery(
    async (): Promise<Answer> => ({
      view,
      request,
      filtered,
      data: await api.queryCommitments({
        dateRange: { start: dateRange.start, end: dateRange.end },
        granularity,
        filters: filtered ? filters : undefined,
        origin: 'commitments:overview',
      }),
    }),
    [request, api],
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

  const { shown, refreshing, failed } = useShownAnswer(overviewQuery.status === 'success' ? overviewQuery.data : null, overviewQuery.status === 'error', view, request);
  const overview = shown?.data ?? null;

  const getFilterValues = useCallback(
    // A dimension's values are its entities with eligible or spot usage, under
    // the other filters: the coverage split by it. Each comes with the usage
    // a filter on it keeps: its eligible usage and what its spot usage cost,
    // so that an entity that runs on spot alone is not listed at nothing.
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
          count: row.coveredOnDemandCost + row.uncoveredOnDemandCost + row.spotCost,
        }));
    },
    [api, dateRange.start, dateRange.end],
  );

  const planFilter = usePlanFilter({ start: dateRange.start, end: dateRange.end, serviceDimension, filters, filterKey, setFilters });

  const typeSeries = useMemo(
    () => (overview === null ? [] : overview.byType.map(t => ({ name: t.type, cost: t.usedCost + t.unusedCost }))),
    [overview],
  );
  const typeColor = useSeriesColors(typeSeries);
  const charts = useMemo(
    () => (overview === null ? null : buildCharts(overview, typeColor, { start: dateRange.start, end: dateRange.end }, granularity)),
    [overview, typeColor, dateRange.start, dateRange.end, granularity],
  );
  const commitments = useMemo(
    () => (overview === null ? [] : overview.commitments.map(row => toCommitmentView(row, overview.dateRange.end))),
    [overview],
  );
  const shownCommitments = useMemo(
    () => commitments.filter(c => (!unusedOnly || hasUnused(c)) && (showEnded || !c.ended)),
    [commitments, unusedOnly, showEnded],
  );
  const unusedCount = useMemo(() => commitments.filter(hasUnused).length, [commitments]);
  const ended = useMemo(() => {
    const rows = commitments.filter(c => c.ended);
    return {
      count: rows.length,
      unused: rows.reduce((sum, c) => sum + c.unusedCost, 0),
      listedUnused: commitments.reduce((sum, c) => sum + c.unusedCost, 0),
    };
  }, [commitments]);
  const listFiltered = unusedOnly || (!showEnded && ended.count > 0);
  // The list is capped with the most unused first: when even its last row has
  // an unused part, the commitments past the cap may have one too.
  const listCapped = overview !== null && overview.commitmentCount > overview.commitments.length;
  const lastListed = commitments.at(-1);
  const unusedCountCapped = listCapped && lastListed !== undefined && hasUnused(lastListed);

  const groupLabel = dimensions.find(d => getDimensionId(d) === groupBy)?.label ?? 'Group';
  const coverageHasSpot = coverageQuery.status === 'success' && coverageQuery.data !== null && coverageQuery.data.rows.some(row => row.spotCost !== 0);
  const coverageCols = useMemo(() => coverageColumns(groupLabel, groupBy, coverageHasSpot), [groupLabel, groupBy, coverageHasSpot]);
  // The spot column is left out while no row has spot usage: a sort by it
  // then has no column to go by, and would leave the rows in no order any
  // header shows. The table goes by its default until the column is back.
  const shownCoverageSorting = useMemo(
    () => (coverageHasSpot || coverageSorting.every(sort => sort.id !== SPOT_COLUMN) ? coverageSorting : DEFAULT_COVERAGE_SORTING),
    [coverageSorting, coverageHasSpot],
  );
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
  // By the filters the answer shown was read under, which are the old ones
  // while new ones are read.
  const active = shown !== null && hasFigures(shown.data, shown.filtered);

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-base font-medium text-text-secondary">Commitments</h1>
          <p className="mt-1 text-xs text-text-muted">What your reservations and savings plans cover, what they save, and what goes unused.</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {active && granularity !== 'hourly' && <HourlyNudge onSwitch={hourlyRetentionDays === null ? null : switchToHourly} />}
          <DateRangePicker
            value={dateRange}
            granularity={granularity}
            onChange={(range, g) => { setDateRange(range); setGranularity(g); }}
            lagDays={lagDays}
          />
        </div>
      </div>

      {hasGcp && (
        <p className="rounded-lg border border-border bg-bg-secondary/50 px-4 py-2 text-xs text-text-secondary">
          Google Cloud reports committed use discounts as credits rather than commitment lines, so this page does not count them yet.
        </p>
      )}

      {/* With no commitment in the period there is nothing to filter; with a
          filter on, the way out of an empty answer is to change it. */}
      {(active || filtered) && (
        <UsageFilters
          dimensions={dimensions}
          filters={filters}
          onFilterChange={setFilters}
          getFilterValues={getFilterValues}
          onPlan={planFilter.onPlan}
          plan={planFilter.plan}
          activePlan={planFilter.activePlan}
        />
      )}

      {overview === null && !failed && <CoinRainLoader height={420} count={10} />}
      {overviewQuery.status === 'error' && <ErrorBox message={overviewQuery.error.message} />}

      {overview !== null && !active && <EmptyPeriod hourly={granularity === 'hourly'} filtered={filtered} />}

      {overview !== null && charts !== null && active && (
        <div>
          {/* Dimmed figures alone do not say they are being read again: a
              marker that stays in view says so. It takes no room, so the
              figures do not move when it comes and goes. */}
          {refreshing && (
            <output className="sticky top-3 z-10 mx-auto -mb-8 flex h-8 w-fit items-center gap-2 rounded-full border border-border bg-bg-primary px-4 text-xs font-medium text-text-primary shadow-lg">
              <span aria-hidden="true" className={SPINNER} />
              <span>Updating the figures…</span>
            </output>
          )}
          <div aria-busy={refreshing} className={`flex flex-col gap-6 transition-opacity motion-reduce:transition-none ${refreshing ? 'opacity-50' : ''}`}>
            <Tiles totals={overview.totals} spot={overview.spot} unusedCount={unusedCount} unusedCountCapped={unusedCountCapped} endedUnused={overview.endedUnused} hourly={granularity === 'hourly'} />
            <TypeTable types={overview.byType} />

            {/* A week by the hour is 168 bars: side by side each chart would give them two pixels. */}
            <div className={`grid grid-cols-1 gap-4 ${granularity === 'hourly' ? '' : 'xl:grid-cols-2'}`}>
              <SegmentBarChart title={charts.coverageTitle} series={charts.coverageSeries} bars={charts.coverageBars} granularity={granularity} totalLabel="Total usage" />
              <SegmentBarChart title="Commitment cost" series={USE_SERIES} bars={charts.useBars} granularity={granularity} totalLabel="Total cost" />
            </div>

            <section aria-labelledby="commitments-coverage-heading" className="rounded-xl border border-border bg-bg-secondary/30">
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div>
                  <h2 id="commitments-coverage-heading" className="text-sm font-medium text-text-primary">Coverage by {groupLabel.toLowerCase()}</h2>
                  <p className="text-xs text-text-muted">
                    Where the eligible usage ran, and how much of it a commitment covered. A name filters the usage to it.
                    {coverageHasSpot && ' Spot cost is what the spot usage there was billed, and is in no other column.'}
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
                  sorting={shownCoverageSorting}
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
              {/* No wrap: a long line about the list wraps in its own column,
                  and the two boxes stay at the right whatever it says. */}
              <div className="flex items-start justify-between gap-6 px-5 py-3">
                <div className="min-w-0">
                  <h2 id="commitments-list-heading" className="text-sm font-medium text-text-primary">
                    {overview.commitmentCount.toLocaleString()} commitment{overview.commitmentCount === 1 ? '' : 's'}
                  </h2>
                  <p className="text-xs text-text-muted">
                    {filtered && 'Those that paid for the usage the filters keep, with their whole figures. '}
                    {listCapped
                      ? `The ${overview.commitments.length.toLocaleString()} with the most unused cost. Cost is amortized over the period.`
                      : 'Cost is amortized over the period.'}
                    {ended.count > 0 && ` ${endedSummary(ended.count, showEnded)}, with ${formatDollars(ended.unused)} of the ${formatDollars(ended.listedUnused)} unused cost listed.`}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-5 gap-y-1">
                  <label className="flex items-center gap-2 text-xs text-text-secondary">
                    <input type="checkbox" checked={showEnded} onChange={(e) => { setShowEnded(e.target.checked); }} className="accent-accent" />
                    <span>Show ended</span>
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
                  // would open whichever commitment takes its place. Keyed on
                  // the answer shown, not on the usage filters picked: the rows
                  // read under the old ones stay until the new ones are in.
                  key={`${unusedOnly ? 'unused' : 'all'}-${showEnded ? 'any' : 'running'}-${shown.request}`}
                  data={shownCommitments}
                  columns={COMMITMENT_COLUMNS}
                  sorting={commitmentSorting}
                  onSortingChange={setCommitmentSorting}
                  renderExpandedRow={renderCommitment}
                  emptyMessage={listEmptyMessage(commitments.length, unusedOnly, showEnded, filtered && overview.totals.usedCost === 0 && overview.totals.unusedCost === 0)}
                  totalRows={listFiltered ? undefined : overview.commitmentCount}
                  height={420}
                  fitRows
                  csvFilename={`costgoblin-commitments-${rangeTag}`}
                />
              </div>
            </section>
          </div>
        </div>
      )}

      {overview !== null && (
        <>
          <AutopilotPointer />
          {active && <Methodology />}
        </>
      )}
    </div>
  );
}
