import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChartLine, ChevronLeft, ChevronRight, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { Budget, BudgetMonthStatus, BudgetsConfig, BudgetStanding, BudgetStatusResult, CostScopeConfig, DateString, Dimension, WidgetSpec } from '@costgoblin/core/browser';
import { DEFAULT_LAG_DAYS, MAX_BUDGETS, monthRange, shiftMonth } from '@costgoblin/core/browser';
import { useCostApi } from '../hooks/use-cost-api.js';
import { useQuery } from '../hooks/use-query.js';
import { BudgetEditor } from '../components/budget-editor.js';
import { BudgetSuggestions } from '../components/budget-suggestions.js';
import { CoinRainLoader } from '../components/coin-rain-loader.js';
import { ConfigLoadError } from '../components/config-load-error.js';
import { ConfirmModal } from '../components/confirm-modal.js';
import { formatDollars, formatShortDate } from '../components/format.js';
import { Button } from '../components/ui/button.js';
import { daysAgo } from '../lib/dates.js';
import { EMPTY_VALUE_LABEL, getDimensionId } from '../lib/dimensions.js';
import { BurndownWidget } from '../widgets/burndown-widget.js';

type Tone = 'positive' | 'warning' | 'negative' | 'neutral';

/** Each standing's chip, and the rule behind it, shown when the chip is
 *  pointed at. The rule names no amount: a `title` ends up in a click's
 *  telemetry breadcrumb. */
const STANDING: Readonly<Record<BudgetStanding, { readonly label: string; readonly tone: Tone; readonly why: string }>> = {
  'under': { label: 'Within budget', tone: 'positive', why: 'The month is over and its total fits the budget.' },
  'on-track': { label: 'On track', tone: 'positive', why: 'Even the high end of the likely range fits the budget.' },
  'at-risk': { label: 'At risk', tone: 'warning', why: 'The forecast fits the budget, but the high end of the likely range does not.' },
  'over-forecast': { label: 'Forecast over budget', tone: 'negative', why: 'The forecast is over the budget; the spend so far is not.' },
  'over': { label: 'Over budget', tone: 'negative', why: 'The spend is already over the budget.' },
  'no-data': { label: 'No data', tone: 'neutral', why: 'No billing data for this month under this budget\u2019s filters.' },
};

const CHIP_TONE: Readonly<Record<Tone, string>> = {
  positive: 'text-positive bg-positive/15 border-positive/40',
  warning: 'text-warning bg-warning/15 border-warning/40',
  negative: 'text-negative bg-negative/15 border-negative/40',
  neutral: 'text-text-secondary bg-bg-tertiary border-border',
};

/** The meter's spend so far, the lighter stretch up to the forecast, and the
 *  faint one up to the high end of the likely range. */
const METER_TONE: Readonly<Record<Tone, { readonly spent: string; readonly forecast: string; readonly range: string }>> = {
  positive: { spent: 'bg-positive', forecast: 'bg-positive/35', range: 'bg-positive/15' },
  warning: { spent: 'bg-warning', forecast: 'bg-warning/35', range: 'bg-warning/15' },
  negative: { spent: 'bg-negative', forecast: 'bg-negative/35', range: 'bg-negative/15' },
  neutral: { spent: 'bg-text-muted', forecast: 'bg-text-muted/35', range: 'bg-text-muted/15' },
};

/** How many of a filter's values a card names before "+N more". */
const SCOPE_VALUES_SHOWN = 3;

/** "December 2026" for a YYYY-MM month. */
function monthLabel(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number);
  if (year === undefined || monthNumber === undefined) return month;
  return new Date(year, monthNumber - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

/** "$200.00 under budget" / "$1.2k over budget". */
function gapLabel(total: number, amount: number): string {
  const gap = total - amount;
  const side = gap > 0 ? 'over' : 'under';
  return `${formatDollars(Math.abs(gap))} ${side} budget`;
}

function percent(value: number, scale: number): string {
  return `${String(Math.max(0, Math.min(100, (value / scale) * 100)))}%`;
}

/** Spend so far, the forecast beyond it, the high end of its likely range
 *  beyond that, and the budget's mark, on one scale. A range that reaches past
 *  the mark is what "At risk" means, so the meter shows it. */
function BudgetMeter({ amount, spent, total, high, tone }: Readonly<{ amount: number; spent: number; total: number; high: number; tone: Tone }>) {
  // Room past the largest, so the budget's mark or the range's end is never
  // flush with the track's edge.
  const scale = Math.max(amount, total, spent, high) * 1.08;
  const colors = METER_TONE[tone];
  return (
    <div className="relative h-2 rounded-full bg-bg-tertiary" aria-hidden="true" data-testid="budget-meter">
      {high > total && (
        <div data-testid="budget-meter-range" className={`absolute inset-y-0 left-0 rounded-full ${colors.range}`} style={{ width: percent(high, scale) }} />
      )}
      {total > spent && (
        <div className={`absolute inset-y-0 left-0 rounded-full ${colors.forecast}`} style={{ width: percent(total, scale) }} />
      )}
      <div className={`absolute inset-y-0 left-0 rounded-full ${colors.spent}`} style={{ width: percent(spent, scale) }} />
      <div className="absolute -inset-y-1 w-0.5 rounded bg-text-primary" style={{ left: percent(amount, scale) }} />
    </div>
  );
}

/** What a card shows of its month: the budget's own status, `reading` while
 *  the month is being read, or `unread` when the read of the whole month
 *  failed, which the page reports once, above the cards. */
type CardStatus = BudgetMonthStatus | 'reading' | 'unread';

function StatusLine({ budget, status }: Readonly<{ budget: Budget; status: Exclude<CardStatus, 'unread'> }>) {
  if (status === 'reading') return <p className="text-xs text-text-muted">Reading the month…</p>;
  if (status.kind === 'error') {
    return <p role="alert" className="text-xs text-warning">Couldn&apos;t read this budget: {status.message}</p>;
  }
  const { forecast } = status;
  const tone = STANDING[status.standing].tone;
  if (forecast.status === 'no-data') {
    return <p className="text-xs text-text-muted">No billing data for this month under this budget&apos;s filters.</p>;
  }
  if (forecast.status === 'complete') {
    return (
      <div className="flex flex-col gap-2">
        <BudgetMeter amount={budget.monthlyAmount} spent={forecast.actual} total={forecast.actual} high={forecast.actual} tone={tone} />
        <p className="text-xs text-text-secondary">
          Total <span className="font-semibold tabular-nums text-text-primary">{formatDollars(forecast.actual)}</span>
          {' '}of {formatDollars(budget.monthlyAmount)} · {gapLabel(forecast.actual, budget.monthlyAmount)}
        </p>
      </div>
    );
  }
  const atRisk = status.standing === 'at-risk';
  return (
    <div className="flex flex-col gap-2">
      <BudgetMeter amount={budget.monthlyAmount} spent={forecast.actual} total={forecast.total} high={forecast.high} tone={tone} />
      <p className="text-xs text-text-secondary">
        Spent <span className="font-semibold tabular-nums text-text-primary">{formatDollars(forecast.actual)}</span>
        {' '}of {formatDollars(budget.monthlyAmount)} · Forecast{' '}
        <span className="font-semibold tabular-nums text-text-primary">{formatDollars(forecast.total)}</span>
        {' '}({gapLabel(forecast.total, budget.monthlyAmount)}) · Likely {formatDollars(forecast.low)} to{' '}
        <span className={atRisk ? 'font-semibold tabular-nums text-warning' : undefined}>{formatDollars(forecast.high)}</span>
      </p>
      {atRisk && (
        <p className="text-xs text-text-muted">
          At risk: the forecast fits, but the month could end as high as {formatDollars(forecast.high)},
          {' '}which is {formatDollars(forecast.high - budget.monthlyAmount)} over the budget.
        </p>
      )}
    </div>
  );
}

function BudgetCard({ budget, status, dimensionLabels, selection, onOpen, onEdit, onDelete }: Readonly<{
  budget: Budget;
  status: CardStatus;
  dimensionLabels: ReadonlyMap<string, string>;
  /** Set while budgets are being picked for a delete: the card shows a
   *  checkbox in place of its own buttons. */
  selection?: { readonly checked: boolean; readonly onToggle: () => void } | undefined;
  /** Opens the budget's month as a chart. Left out where the chart is
   *  already on screen. */
  onOpen?: (() => void) | undefined;
  onEdit: () => void;
  onDelete: () => void;
}>) {
  const scope = Object.entries(budget.filters);
  const standing = typeof status === 'object' && status.kind === 'forecast' ? STANDING[status.standing] : null;
  // The buttons are named "Edit <name>" and "Delete <name>" by reference to
  // the heading, not with the name in an `aria-label`: a click's telemetry
  // breadcrumb records that attribute, and a budget's name is the user's own.
  const nameId = useId();
  const chartId = useId();
  const editId = useId();
  const deleteId = useId();
  const opens = selection === undefined && onOpen !== undefined;
  return (
    <li className="rounded-xl border border-border bg-bg-secondary/50 px-4 py-3" data-testid="budget-card">
      <div className="flex flex-wrap items-center gap-2">
        {selection !== undefined && (
          <input type="checkbox" className="accent-accent shrink-0" checked={selection.checked} onChange={selection.onToggle} aria-labelledby={nameId} />
        )}
        <h3 id={nameId} className="text-sm font-semibold text-text-primary">
          {opens ? <button type="button" className="rounded text-left hover:underline" onClick={onOpen}>{budget.name}</button> : budget.name}
        </h3>
        {scope.length === 0 && <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-text-muted">Whole bill</span>}
        {scope.map(([id, values]) => {
          const shown = (values ?? []).map(v => (v === '' ? EMPTY_VALUE_LABEL : v));
          const more = shown.length - SCOPE_VALUES_SHOWN;
          // The whole list shows on hover as text of its own, not as a
          // `title`: a click's telemetry breadcrumb records that attribute,
          // and the values are the user's accounts and tags.
          return (
            <span key={id} className="group relative rounded border border-border px-1.5 py-0.5 text-[11px] text-text-secondary">
              <span className="text-text-muted">{dimensionLabels.get(id) ?? id}:</span>{' '}
              {shown.slice(0, SCOPE_VALUES_SHOWN).join(', ')}
              {more > 0 && ` +${String(more)} more`}
              {more > 0 && (
                <span
                  role="tooltip"
                  data-testid="budget-scope-values"
                  className="pointer-events-none absolute left-0 top-full z-10 mt-1 hidden w-max max-w-xs rounded-md border border-border bg-bg-primary px-2 py-1 text-text-secondary shadow-lg group-hover:block"
                >
                  {shown.join(', ')}
                </span>
              )}
            </span>
          );
        })}
        <span className="ml-auto flex items-center gap-1">
          {standing !== null && (
            <span title={standing.why} className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${CHIP_TONE[standing.tone]}`}>{standing.label}</span>
          )}
          <span className="text-sm font-semibold tabular-nums text-text-primary">{formatDollars(budget.monthlyAmount)}</span>
          <span className="text-xs text-text-muted">/ month</span>
          {opens && (
            <Button id={chartId} variant="ghost" size="icon" className="h-7 w-7" aria-label="Chart" aria-labelledby={`${chartId} ${nameId}`} onClick={onOpen}>
              <ChartLine size={14} />
            </Button>
          )}
          {selection === undefined && (
            <>
              <Button id={editId} variant="ghost" size="icon" className="h-7 w-7" aria-label="Edit" aria-labelledby={`${editId} ${nameId}`} onClick={onEdit}>
                <Pencil size={14} />
              </Button>
              <Button id={deleteId} variant="ghost" size="icon" className="h-7 w-7" aria-label="Delete" aria-labelledby={`${deleteId} ${nameId}`} onClick={onDelete}>
                <Trash2 size={14} />
              </Button>
            </>
          )}
        </span>
      </div>
      {status !== 'unread' && (
        <div className="mt-3">
          <StatusLine budget={budget} status={status} />
        </div>
      )}
    </li>
  );
}

/** A budget's month as the pacing chart: the spend so far over the budget's
 *  scope, the forecast and its likely range to the month's last day, the
 *  month before, and the budget as a line. `cutoff` is the newest day the
 *  cost scope's freshness lag lets a query read. */
function BudgetPacingChart({ budget, month, cutoff, dimensions }: Readonly<{
  budget: Budget;
  month: string;
  cutoff: DateString;
  dimensions: readonly Dimension[];
}>) {
  const period = monthRange(month);
  const before = shiftMonth(month, -1);
  const previous = before === null ? null : monthRange(before);
  if (period === null || previous === null) return null;
  if (cutoff < period.start) {
    return (
      <p className="rounded-xl border border-dashed border-border px-6 py-8 text-center text-sm text-text-muted">
        No day of {monthLabel(month)} can be read yet. The chart starts with its first day of billing data.
      </p>
    );
  }
  // The days that can be read, with the whole month beside them while it
  // goes on: the chart then runs to the month's last day and projects it.
  const monthGoesOn = cutoff < period.end;
  const readableEnd = monthGoesOn ? cutoff : period.end;
  const spec: WidgetSpec = { id: `budget-${budget.id}`, type: 'burndown', size: 'full', title: 'Spend against the budget', budget: budget.monthlyAmount };
  return (
    <BurndownWidget
      spec={spec}
      dateRange={{ start: period.start, end: readableEnd }}
      previousDateRange={previous}
      calendarPeriod={monthGoesOn ? { period, previous } : undefined}
      compareEnabled
      granularity="daily"
      globalFilters={budget.filters}
      dimensions={dimensions}
      onSetFilter={() => undefined}
    />
  );
}

type Editing =
  | { readonly kind: 'none' }
  | { readonly kind: 'new' }
  | { readonly kind: 'suggest' }
  | { readonly kind: 'edit'; readonly budget: Budget }
  | { readonly kind: 'delete'; readonly budget: Budget }
  | { readonly kind: 'delete-many'; readonly ids: ReadonlySet<string> };

/** Monthly budgets against the month-end forecast, one card per budget. */
export function Budgets() {
  const api = useCostApi();
  const currentMonth = daysAgo(0).slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  // What the last save wrote. Until a save, the list is what budgets.yaml held
  // when the page opened.
  const [saved, setSaved] = useState<BudgetsConfig | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [editing, setEditing] = useState<Editing>({ kind: 'none' });
  const [deleteError, setDeleteError] = useState<{ readonly what: string; readonly message: string } | null>(null);
  // The budgets ticked for a delete; null while none are being picked.
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  // The budget whose month is open as a chart.
  const [openId, setOpenId] = useState<string | null>(null);

  const configQuery = useQuery<BudgetsConfig>(() => api.getBudgets(), [api, loadAttempt], { urgent: true });
  const config = saved ?? (configQuery.status === 'success' ? configQuery.data : null);
  const dimensionsQuery = useQuery<Dimension[]>(() => api.getDimensions(), [api]);
  const dimensions = useMemo(() => (dimensionsQuery.status === 'success' ? dimensionsQuery.data : []), [dimensionsQuery]);
  const dimensionLabels = useMemo(() => new Map(dimensions.map(d => [String(getDimensionId(d)), d.label])), [dimensions]);
  const costScopeQuery = useQuery<CostScopeConfig>(() => api.getCostScope(), [api]);
  const cutoff = costScopeQuery.status === 'success' ? daysAgo(costScopeQuery.data.lagDays ?? DEFAULT_LAG_DAYS) : null;

  // A month's statuses are a chain of queries in the main process, one budget
  // after another. Stepping to another month, or saving, starts a new chain:
  // the one still running is cancelled rather than left to run to its end
  // beside it. Not on mount, when nothing of this page is running yet.
  const cancelReadyRef = useRef(false);
  useEffect(() => {
    if (!cancelReadyRef.current) {
      cancelReadyRef.current = true;
      return;
    }
    api.cancelPendingQueries().catch(() => undefined);
  }, [month, saved, api]);

  const budgetCount = config?.budgets.length ?? 0;
  const statusQuery = useQuery<BudgetStatusResult | null>(
    () => (budgetCount === 0 ? Promise.resolve(null) : api.queryBudgetStatus({ month, origin: 'view:budgets' })),
    // `config` changes identity on each save, which is when the statuses are stale.
    [api, month, config],
  );
  const statuses = useMemo(() => {
    const byId = new Map<string, BudgetMonthStatus>();
    if (statusQuery.status === 'success' && statusQuery.data !== null) {
      for (const s of statusQuery.data.statuses) byId.set(s.budget.id, s.status);
    }
    return byId;
  }, [statusQuery]);
  const asOf = useMemo(() => {
    for (const status of statuses.values()) {
      if (status.kind === 'forecast' && status.asOf !== null) return status.asOf;
    }
    return null;
  }, [statuses]);

  // A delete is saved after its confirmation has closed, with the list still
  // on screen as it was. A second change made before that save settled was
  // worked out from that list, and its own save wrote the deleted budget
  // back. So the saves run one after another, and each applies its change to
  // what the save before it wrote, which the page may not have rendered yet.
  const writtenRef = useRef<readonly Budget[] | null>(null);
  const savesRef = useRef<Promise<void>>(Promise.resolve());

  function save(change: (budgets: readonly Budget[]) => readonly Budget[]): Promise<void> {
    const listed = config?.budgets ?? [];
    const run = async (): Promise<void> => {
      const nextConfig: BudgetsConfig = { budgets: change(writtenRef.current ?? listed) };
      await api.saveBudgets(nextConfig);
      writtenRef.current = nextConfig.budgets;
      setSaved(nextConfig);
      // A delete that failed earlier is not what the list shows any more.
      setDeleteError(null);
    };
    const result = savesRef.current.then(run);
    // A save that was refused does not hold back the one after it.
    savesRef.current = result.catch(() => undefined);
    return result;
  }

  async function saveEdited(budget: Budget): Promise<void> {
    await save(budgets => (budgets.some(b => b.id === budget.id) ? budgets.map(b => (b.id === budget.id ? budget : b)) : [...budgets, budget]));
    setEditing({ kind: 'none' });
  }

  async function saveSuggested(suggested: readonly Budget[]): Promise<void> {
    await save(budgets => [...budgets, ...suggested]);
    setEditing({ kind: 'none' });
  }

  function confirmDelete(budget: Budget): void {
    setEditing({ kind: 'none' });
    save(budgets => budgets.filter(b => b.id !== budget.id)).catch((err: unknown) => {
      setDeleteError({ what: 'the budget', message: err instanceof Error ? err.message : String(err) });
    });
  }

  /** One save for every ticked budget. A refused save leaves them ticked. */
  function confirmDeleteMany(ids: ReadonlySet<string>): void {
    setEditing({ kind: 'none' });
    save(budgets => budgets.filter(b => !ids.has(b.id))).then(
      () => { setSelection(null); },
      (err: unknown) => { setDeleteError({ what: 'the budgets', message: err instanceof Error ? err.message : String(err) }); },
    );
  }

  function toggleSelected(id: string): void {
    setSelection((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // A budget deleted while its chart is open leaves the list.
  const opened = openId === null ? null : (config?.budgets ?? []).find(b => b.id === openId) ?? null;
  const selectedCount = selection === null ? 0 : (config?.budgets ?? []).filter(b => selection.has(b.id)).length;
  const allSelected = budgetCount > 0 && selectedCount === budgetCount;

  const previousMonth = shiftMonth(month, -1);
  const nextMonth = shiftMonth(month, 1);

  return (
    <div className="flex flex-col gap-4 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <h2 className="text-lg font-semibold text-text-primary">Budgets</h2>
          <p className="text-xs text-text-muted">
            A monthly amount for the whole bill or for part of it, checked against the month-end forecast.
            {asOf !== null && ` Data through ${formatShortDate(asOf)}.`}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label="Previous month"
            disabled={previousMonth === null}
            onClick={() => { if (previousMonth !== null) setMonth(previousMonth); }}
          >
            <ChevronLeft size={16} />
          </Button>
          <span className="min-w-32 text-center text-sm font-medium text-text-primary" aria-live="polite">{monthLabel(month)}</span>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label="Next month"
            disabled={nextMonth === null || month >= currentMonth}
            onClick={() => { if (nextMonth !== null) setMonth(nextMonth); }}
          >
            <ChevronRight size={16} />
          </Button>
          {month !== currentMonth && (
            <Button variant="ghost" size="sm" onClick={() => { setMonth(currentMonth); }}>This month</Button>
          )}
        </div>
        {opened === null && selection === null && (
          <>
            {budgetCount > 0 && (
              <Button variant="ghost" size="sm" onClick={() => { setSelection(new Set()); }}>Select</Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={config === null || dimensionsQuery.status !== 'success' || budgetCount >= MAX_BUDGETS}
              title={budgetCount >= MAX_BUDGETS ? `A workspace holds up to ${String(MAX_BUDGETS)} budgets.` : undefined}
              onClick={() => { setEditing({ kind: 'suggest' }); }}
            >
              <Sparkles size={14} /> Suggest budgets
            </Button>
            <Button
              size="sm"
              disabled={config === null || budgetCount >= MAX_BUDGETS}
              title={budgetCount >= MAX_BUDGETS ? `A workspace holds up to ${String(MAX_BUDGETS)} budgets.` : undefined}
              onClick={() => { setEditing({ kind: 'new' }); }}
            >
              <Plus size={14} /> Add budget
            </Button>
          </>
        )}
        {opened === null && selection !== null && (
          <fieldset className="m-0 flex min-w-0 items-center gap-2 border-0 p-0" aria-label="Selected budgets">
            <span className="text-sm tabular-nums text-text-secondary" aria-live="polite">{String(selectedCount)} selected</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => { setSelection(allSelected ? new Set() : new Set((config?.budgets ?? []).map(b => b.id))); }}
            >
              {allSelected ? 'Select none' : 'Select all'}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={selectedCount === 0}
              onClick={() => { setEditing({ kind: 'delete-many', ids: selection }); }}
            >
              <Trash2 size={14} /> Delete
            </Button>
            <Button variant="outline" size="sm" onClick={() => { setSelection(null); }}>Done</Button>
          </fieldset>
        )}
      </div>

      {config === null && configQuery.status === 'error' && (
        <ConfigLoadError
          title="budgets.yaml didn't load"
          hint="The file is left as it is. Fix or delete it in the workspace's config folder, then retry."
          message={configQuery.error.message}
          onRetry={() => { setLoadAttempt(n => n + 1); }}
        />
      )}
      {config === null && configQuery.status !== 'error' && <CoinRainLoader height={160} count={4} />}

      {deleteError !== null && (
        <p role="alert" className="rounded-lg border border-negative/50 bg-negative-muted px-3 py-2 text-sm text-negative">
          Couldn&apos;t delete {deleteError.what}: {deleteError.message}
        </p>
      )}
      {statusQuery.status === 'error' && (
        <p role="alert" className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-warning">
          Couldn&apos;t read {monthLabel(month)}: {statusQuery.error.message}
        </p>
      )}

      {config !== null && budgetCount === 0 && (
        <div className="rounded-xl border border-dashed border-border px-6 py-10 text-center">
          <p className="text-sm font-medium text-text-primary">No budgets yet</p>
          <p className="mt-1 text-xs text-text-muted">
            Set a monthly amount for the whole bill, or for a team, an account or a service. Each month shows what was spent, where it is heading and whether that fits.
          </p>
          <p className="mt-1 text-xs text-text-muted">
            Suggest budgets proposes one per service, account or team from what each cost in the last months.
          </p>
        </div>
      )}

      {config !== null && budgetCount > 0 && opened === null && (
        <ul className="flex flex-col gap-3">
          {config.budgets.map(budget => (
            <BudgetCard
              key={budget.id}
              budget={budget}
              status={statusQuery.status === 'error' ? 'unread' : statuses.get(budget.id) ?? 'reading'}
              dimensionLabels={dimensionLabels}
              selection={selection === null ? undefined : { checked: selection.has(budget.id), onToggle: () => { toggleSelected(budget.id); } }}
              onOpen={() => { setOpenId(budget.id); }}
              onEdit={() => { setEditing({ kind: 'edit', budget }); }}
              onDelete={() => { setEditing({ kind: 'delete', budget }); }}
            />
          ))}
        </ul>
      )}

      {opened !== null && (
        <div className="flex flex-col gap-3">
          <div>
            <Button variant="ghost" size="sm" onClick={() => { setOpenId(null); }}>
              <ArrowLeft size={14} /> All budgets
            </Button>
          </div>
          <ul className="flex flex-col gap-3">
            <BudgetCard
              budget={opened}
              status={statusQuery.status === 'error' ? 'unread' : statuses.get(opened.id) ?? 'reading'}
              dimensionLabels={dimensionLabels}
              onEdit={() => { setEditing({ kind: 'edit', budget: opened }); }}
              onDelete={() => { setEditing({ kind: 'delete', budget: opened }); }}
            />
          </ul>
          {cutoff !== null && <BudgetPacingChart budget={opened} month={month} cutoff={cutoff} dimensions={dimensions} />}
        </div>
      )}

      {(editing.kind === 'new' || editing.kind === 'edit') && (
        <BudgetEditor
          initial={editing.kind === 'edit' ? editing.budget : null}
          dimensions={dimensionsQuery.status === 'success' ? dimensions : null}
          onSave={saveEdited}
          onClose={() => { setEditing({ kind: 'none' }); }}
        />
      )}
      {editing.kind === 'suggest' && config !== null && (
        <BudgetSuggestions
          dimensions={dimensions}
          existing={config.budgets}
          onCreate={saveSuggested}
          onClose={() => { setEditing({ kind: 'none' }); }}
        />
      )}
      {editing.kind === 'delete-many' && (
        <ConfirmModal
          title={selectedCount === 1 ? 'Delete 1 budget?' : `Delete ${String(selectedCount)} budgets?`}
          message="They are removed from budgets.yaml. No billing data is touched."
          confirmLabel="Delete"
          destructive
          onConfirm={() => { confirmDeleteMany(editing.ids); }}
          onCancel={() => { setEditing({ kind: 'none' }); }}
        />
      )}
      {editing.kind === 'delete' && (
        <ConfirmModal
          title={`Delete "${editing.budget.name}"?`}
          message="The budget is removed from budgets.yaml. No billing data is touched."
          confirmLabel="Delete"
          destructive
          onConfirm={() => { confirmDelete(editing.budget); }}
          onCancel={() => { setEditing({ kind: 'none' }); }}
        />
      )}
    </div>
  );
}
