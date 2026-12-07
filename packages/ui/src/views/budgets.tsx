import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { Budget, BudgetMonthStatus, BudgetsConfig, BudgetStanding, BudgetStatusResult, Dimension } from '@costgoblin/core/browser';
import { MAX_BUDGETS, shiftMonth } from '@costgoblin/core/browser';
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

type Tone = 'positive' | 'warning' | 'negative' | 'neutral';

const STANDING: Readonly<Record<BudgetStanding, { readonly label: string; readonly tone: Tone }>> = {
  'under': { label: 'Within budget', tone: 'positive' },
  'on-track': { label: 'On track', tone: 'positive' },
  'at-risk': { label: 'At risk', tone: 'warning' },
  'over-forecast': { label: 'Forecast over budget', tone: 'negative' },
  'over': { label: 'Over budget', tone: 'negative' },
  'no-data': { label: 'No data', tone: 'neutral' },
};

const CHIP_TONE: Readonly<Record<Tone, string>> = {
  positive: 'text-positive bg-positive/15 border-positive/40',
  warning: 'text-warning bg-warning/15 border-warning/40',
  negative: 'text-negative bg-negative/15 border-negative/40',
  neutral: 'text-text-secondary bg-bg-tertiary border-border',
};

/** The meter's spend so far, and the lighter stretch up to the forecast. */
const METER_TONE: Readonly<Record<Tone, { readonly spent: string; readonly forecast: string }>> = {
  positive: { spent: 'bg-positive', forecast: 'bg-positive/35' },
  warning: { spent: 'bg-warning', forecast: 'bg-warning/35' },
  negative: { spent: 'bg-negative', forecast: 'bg-negative/35' },
  neutral: { spent: 'bg-text-muted', forecast: 'bg-text-muted/35' },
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

/** Spend so far, the forecast beyond it and the budget's mark, on one scale. */
function BudgetMeter({ amount, spent, total, tone }: Readonly<{ amount: number; spent: number; total: number; tone: Tone }>) {
  // Room past the larger of the two, so the budget's mark or the forecast's
  // end is never flush with the track's edge.
  const scale = Math.max(amount, total, spent) * 1.08;
  const colors = METER_TONE[tone];
  return (
    <div className="relative h-2 rounded-full bg-bg-tertiary" aria-hidden="true" data-testid="budget-meter">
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
        <BudgetMeter amount={budget.monthlyAmount} spent={forecast.actual} total={forecast.actual} tone={tone} />
        <p className="text-xs text-text-secondary">
          Total <span className="font-semibold tabular-nums text-text-primary">{formatDollars(forecast.actual)}</span>
          {' '}of {formatDollars(budget.monthlyAmount)} · {gapLabel(forecast.actual, budget.monthlyAmount)}
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <BudgetMeter amount={budget.monthlyAmount} spent={forecast.actual} total={forecast.total} tone={tone} />
      <p className="text-xs text-text-secondary">
        Spent <span className="font-semibold tabular-nums text-text-primary">{formatDollars(forecast.actual)}</span>
        {' '}of {formatDollars(budget.monthlyAmount)} · Forecast{' '}
        <span className="font-semibold tabular-nums text-text-primary">{formatDollars(forecast.total)}</span>
        {' '}({gapLabel(forecast.total, budget.monthlyAmount)}) · Likely {formatDollars(forecast.low)} to {formatDollars(forecast.high)}
      </p>
    </div>
  );
}

function BudgetCard({ budget, status, dimensionLabels, onEdit, onDelete }: Readonly<{
  budget: Budget;
  status: CardStatus;
  dimensionLabels: ReadonlyMap<string, string>;
  onEdit: () => void;
  onDelete: () => void;
}>) {
  const scope = Object.entries(budget.filters);
  const standing = typeof status === 'object' && status.kind === 'forecast' ? STANDING[status.standing] : null;
  // The buttons are named "Edit <name>" and "Delete <name>" by reference to
  // the heading, not with the name in an `aria-label`: a click's telemetry
  // breadcrumb records that attribute, and a budget's name is the user's own.
  const nameId = useId();
  const editId = useId();
  const deleteId = useId();
  return (
    <li className="rounded-xl border border-border bg-bg-secondary/50 px-4 py-3" data-testid="budget-card">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={nameId} className="text-sm font-semibold text-text-primary">{budget.name}</h3>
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
            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${CHIP_TONE[standing.tone]}`}>{standing.label}</span>
          )}
          <span className="text-sm font-semibold tabular-nums text-text-primary">{formatDollars(budget.monthlyAmount)}</span>
          <span className="text-xs text-text-muted">/ month</span>
          <Button id={editId} variant="ghost" size="icon" className="h-7 w-7" aria-label="Edit" aria-labelledby={`${editId} ${nameId}`} onClick={onEdit}>
            <Pencil size={14} />
          </Button>
          <Button id={deleteId} variant="ghost" size="icon" className="h-7 w-7" aria-label="Delete" aria-labelledby={`${deleteId} ${nameId}`} onClick={onDelete}>
            <Trash2 size={14} />
          </Button>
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

type Editing =
  | { readonly kind: 'none' }
  | { readonly kind: 'new' }
  | { readonly kind: 'suggest' }
  | { readonly kind: 'edit'; readonly budget: Budget }
  | { readonly kind: 'delete'; readonly budget: Budget };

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
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const configQuery = useQuery<BudgetsConfig>(() => api.getBudgets(), [api, loadAttempt], { urgent: true });
  const config = saved ?? (configQuery.status === 'success' ? configQuery.data : null);
  const dimensionsQuery = useQuery<Dimension[]>(() => api.getDimensions(), [api]);
  const dimensions = useMemo(() => (dimensionsQuery.status === 'success' ? dimensionsQuery.data : []), [dimensionsQuery]);
  const dimensionLabels = useMemo(() => new Map(dimensions.map(d => [String(getDimensionId(d)), d.label])), [dimensions]);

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

  async function save(next: readonly Budget[]): Promise<void> {
    const nextConfig: BudgetsConfig = { budgets: next };
    await api.saveBudgets(nextConfig);
    setSaved(nextConfig);
    // A delete that failed earlier is not what the list shows any more.
    setDeleteError(null);
  }

  async function saveEdited(budget: Budget): Promise<void> {
    const budgets = config?.budgets ?? [];
    const exists = budgets.some(b => b.id === budget.id);
    await save(exists ? budgets.map(b => (b.id === budget.id ? budget : b)) : [...budgets, budget]);
    setEditing({ kind: 'none' });
  }

  async function saveSuggested(suggested: readonly Budget[]): Promise<void> {
    await save([...(config?.budgets ?? []), ...suggested]);
    setEditing({ kind: 'none' });
  }

  function confirmDelete(budget: Budget): void {
    setEditing({ kind: 'none' });
    save((config?.budgets ?? []).filter(b => b.id !== budget.id)).catch((err: unknown) => {
      setDeleteError(err instanceof Error ? err.message : String(err));
    });
  }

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
          Couldn&apos;t delete the budget: {deleteError}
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

      {config !== null && budgetCount > 0 && (
        <ul className="flex flex-col gap-3">
          {config.budgets.map(budget => (
            <BudgetCard
              key={budget.id}
              budget={budget}
              status={statusQuery.status === 'error' ? 'unread' : statuses.get(budget.id) ?? 'reading'}
              dimensionLabels={dimensionLabels}
              onEdit={() => { setEditing({ kind: 'edit', budget }); }}
              onDelete={() => { setEditing({ kind: 'delete', budget }); }}
            />
          ))}
        </ul>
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
