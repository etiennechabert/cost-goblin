import { useId, useMemo, useState } from 'react';
import type { Budget, BudgetSuggestion, Dimension } from '@costgoblin/core/browser';
import {
  asDimensionId,
  asDollars,
  asTagValue,
  completeMonthsBefore,
  DEFAULT_LAG_DAYS,
  holdsSpend,
  MAX_BUDGETS,
  monthRange,
  monthsHeldWhole,
  suggestBudgets,
  suggestedBudgetName,
  SUGGESTION_HEADROOM,
  SUGGESTIONS_PER_DIMENSION,
} from '@costgoblin/core/browser';
import { useCostApi } from '../hooks/use-cost-api.js';
import { useQuery } from '../hooks/use-query.js';
import { daysAgo, shiftDay } from '../lib/dates.js';
import { getDimensionId } from '../lib/dimensions.js';
import { TOTALS_GROUP_BY } from '../widgets/widget.js';
import { parseMonthlyAmount } from './budget-editor.js';
import { formatDollars } from './format.js';
import { TitledModal } from './titled-modal.js';
import { Button } from './ui/button.js';

/** The suggestions of one dimension, and how many of its values were left
 *  out because a budget already covers exactly that value. */
interface DimensionSuggestions {
  readonly dimensionId: string;
  /** The months its averages are over, newest first, as YYYY-MM: of the
   *  months read, those that hold spend for the dimension. A workspace with
   *  two months of history is told so, not shown the three that were read. */
  readonly months: readonly string[];
  readonly suggestions: readonly BudgetSuggestion[];
  readonly alreadyBudgeted: number;
}

interface Loaded {
  /** Whether the workspace holds one of the last complete months whole.
   *  Without one there is nothing to average. */
  readonly hasWholeMonth: boolean;
  readonly dimensions: readonly DimensionSuggestions[];
}

/** How far before the oldest month the workspace's days are looked for: a
 *  day with data in that stretch says the month was held from its first day,
 *  even if the 1st itself had no spend. */
const HISTORY_PROBE_DAYS = 7;

/** "Sep, Oct and Nov 2026" for months given newest first. */
function monthsLabel(months: readonly string[]): string {
  const oldestFirst = [...months].reverse();
  const names = oldestFirst.map((month) => {
    const [year, monthNumber] = month.split('-').map(Number);
    if (year === undefined || monthNumber === undefined) return month;
    return new Date(Date.UTC(year, monthNumber - 1, 1)).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  });
  const lastYear = oldestFirst.at(-1)?.slice(0, 4) ?? '';
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}` : names[0] ?? '';
  return `${list} ${lastYear}`;
}

/** Whether a budget already covers exactly this one value of the dimension. */
function hasBudgetFor(existing: readonly Budget[], dimensionId: string, value: string): boolean {
  return existing.some((budget) => {
    const filters = Object.entries(budget.filters);
    const [only] = filters;
    return filters.length === 1 && only?.[0] === dimensionId && only[1]?.length === 1 && only[1][0] === value;
  });
}

const rowKey = (dimensionId: string, value: string): string => `${dimensionId}\u0000${value}`;

function SuggestionRow({ suggestion, ticked, amount, invalid, onToggle, onAmount }: Readonly<{
  suggestion: BudgetSuggestion;
  ticked: boolean;
  amount: string;
  invalid: boolean;
  onToggle: () => void;
  onAmount: (typed: string) => void;
}>) {
  // The inputs are named by the row's visible text, not with the value in an
  // `aria-label`: a click's telemetry breadcrumb records that attribute, and
  // the values are the user's accounts, teams and services.
  const nameId = useId();
  const amountId = useId();
  return (
    <li className="flex items-center gap-3 py-1.5 text-sm">
      <input type="checkbox" className="accent-accent shrink-0" checked={ticked} onChange={onToggle} aria-labelledby={nameId} />
      <span id={nameId} className={`min-w-0 flex-1 truncate ${ticked ? 'text-text-primary' : 'text-text-muted'}`}>{suggestion.label}</span>
      <span className="shrink-0 text-xs tabular-nums text-text-muted">avg {formatDollars(suggestion.averageMonth)}</span>
      <span id={amountId} className="sr-only">Monthly budget for</span>
      <input
        className="w-28 shrink-0 rounded-md border border-border bg-bg-primary px-2 py-1 text-right text-sm tabular-nums text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
        value={amount}
        inputMode="decimal"
        disabled={!ticked}
        aria-labelledby={`${amountId} ${nameId}`}
        aria-invalid={invalid}
        onChange={(e) => { onAmount(e.target.value); }}
      />
    </li>
  );
}

/** The dialog that proposes a budget for each of the costliest values of the
 *  dimensions picked, from what they cost in the last complete months. The
 *  user unticks rows, adjusts amounts, and creates the rest in one save.
 *  `onCreate` rejects with why the save failed, which the dialog shows. */
export function BudgetSuggestions({ dimensions, existing, onCreate, onClose }: Readonly<{
  dimensions: readonly Dimension[];
  existing: readonly Budget[];
  onCreate: (budgets: readonly Budget[]) => Promise<void>;
  onClose: () => void;
}>) {
  const api = useCostApi();
  const sectionId = useId();
  const offered = useMemo(() => dimensions.map(d => ({ id: String(getDimensionId(d)), label: d.label })), [dimensions]);
  const [picked, setPicked] = useState<readonly string[]>(() => (offered.some(d => d.id === 'service') ? ['service'] : []));
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  // An amount as typed; a row nobody edited shows its suggestion.
  const [typed, setTyped] = useState<ReadonlyMap<string, string>>(new Map());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const query = useQuery<Loaded>(async () => {
    if (picked.length === 0) return { hasWholeMonth: true, dimensions: [] };
    const { lagDays } = await api.getCostScope();
    const cutoff = daysAgo(lagDays ?? DEFAULT_LAG_DAYS);
    const candidates = completeMonthsBefore(cutoff);
    // The months are averaged as whole months, so one the workspace holds
    // part of is left out: synced from the 16th, or last synced on the 20th.
    // The days it holds are read from the bill's own daily totals, up to the
    // newest day a query can read: a day with data after a month's last says
    // the month was held to its end, even if that last day had no spend.
    const oldest = monthRange(candidates.at(-1) ?? '');
    if (oldest === null) return { hasWholeMonth: false, dimensions: [] };
    const { days } = await api.queryDailyCosts({
      dateRange: { start: shiftDay(oldest.start, -HISTORY_PROBE_DAYS), end: cutoff },
      filters: {},
      groupBy: TOTALS_GROUP_BY,
      granularity: 'daily',
      origin: 'budgets:suggest:history',
    });
    const held = days.filter(d => d.total !== 0).map(d => String(d.date)).sort((a, b) => a.localeCompare(b));
    const months = monthsHeldWhole(candidates, held[0] ?? '9999-12-31', held.at(-1) ?? '');
    if (months.length === 0) return { hasWholeMonth: false, dimensions: [] };
    const perDimension = await Promise.all(picked.map(async (dimensionId): Promise<DimensionSuggestions> => {
      const costs = await Promise.all(months.map(async (month) => {
        const range = monthRange(month);
        if (range === null) return [];
        const values = await api.getFilterValues(dimensionId, {}, range, undefined, `budgets:suggest:${dimensionId}`);
        return values.map(v => ({ value: v.value, label: v.label, cost: v.count }));
      }));
      // Every value is ranked, so one that already has a budget does not
      // take a place in the list: the next costliest moves up.
      const shown: BudgetSuggestion[] = [];
      let alreadyBudgeted = 0;
      for (const suggestion of suggestBudgets(costs, { limit: Number.POSITIVE_INFINITY })) {
        if (shown.length === SUGGESTIONS_PER_DIMENSION) break;
        if (hasBudgetFor(existing, dimensionId, suggestion.value)) alreadyBudgeted += 1;
        else shown.push(suggestion);
      }
      return { dimensionId, months: months.filter((_, i) => holdsSpend(costs[i] ?? [])), suggestions: shown, alreadyBudgeted };
    }));
    return { hasWholeMonth: true, dimensions: perDimension };
  }, [api, picked, existing]);

  const loaded = query.status === 'success' ? query.data : null;
  const rows = useMemo(() => (loaded?.dimensions ?? []).flatMap(d => d.suggestions.map(s => ({ dimensionId: d.dimensionId, suggestion: s, key: rowKey(d.dimensionId, s.value) }))), [loaded]);
  const amountOf = (key: string, suggestion: BudgetSuggestion): string => typed.get(key) ?? String(suggestion.monthlyAmount);
  const chosen = rows.filter(r => !unticked.has(r.key));
  const invalid = chosen.filter(r => parseMonthlyAmount(amountOf(r.key, r.suggestion)) === null);
  const room = MAX_BUDGETS - existing.length;

  function toggleDimension(id: string): void {
    setPicked(prev => (prev.includes(id) ? prev.filter(other => other !== id) : [...prev, id]));
  }

  function toggleRow(key: string): void {
    setUnticked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function create(): void {
    if (saving || chosen.length === 0 || invalid.length > 0 || chosen.length > room) return;
    const budgets = chosen.flatMap((row): Budget[] => {
      const amount = parseMonthlyAmount(amountOf(row.key, row.suggestion));
      if (amount === null) return [];
      return [{
        id: crypto.randomUUID(),
        name: suggestedBudgetName(row.suggestion.label, row.suggestion.value, labelOf(row.dimensionId)),
        monthlyAmount: asDollars(amount),
        filters: { [asDimensionId(row.dimensionId)]: [asTagValue(row.suggestion.value)] },
      }];
    });
    setSaving(true);
    setSaveError(null);
    onCreate(budgets).catch((err: unknown) => {
      setSaveError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    });
  }

  const labelOf = (dimensionId: string): string => offered.find(d => d.id === dimensionId)?.label ?? dimensionId;
  const headroomPercent = String(Math.round(SUGGESTION_HEADROOM * 100));

  return (
    <TitledModal title="Suggest budgets" onClose={onClose} dismissable={!saving}>
      <div className="flex flex-col gap-2">
        <p className="text-xs text-text-muted">
          Pick what to budget by. Each of its costliest values gets a budget: what it cost in an average month, plus {headroomPercent}%, rounded up.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {offered.map(d => (
            <button
              key={d.id}
              type="button"
              aria-pressed={picked.includes(d.id)}
              disabled={saving}
              onClick={() => { toggleDimension(d.id); }}
              className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${picked.includes(d.id) ? 'border-accent bg-accent/15 text-text-primary' : 'border-border text-text-secondary hover:bg-bg-tertiary'}`}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>

      {picked.length === 0 && <p className="text-sm text-text-muted">No dimension picked yet.</p>}
      {picked.length > 0 && (query.status === 'idle' || query.status === 'loading') && (
        <p className="text-sm text-text-muted">Reading the last months…</p>
      )}
      {query.status === 'error' && (
        <p role="alert" className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-warning">
          Couldn&apos;t read the past months: {query.error.message}
        </p>
      )}

      {loaded !== null && picked.length > 0 && !loaded.hasWholeMonth && (
        <p className="text-sm text-text-muted">
          A suggestion needs one complete month of billing data, and this workspace does not hold one yet.
        </p>
      )}
      {loaded !== null && picked.length > 0 && loaded.hasWholeMonth && (
        <div className="flex max-h-[50vh] flex-col gap-4 overflow-y-auto pr-1">
          {loaded.dimensions.map((d, index) => {
            // Numbered, not named after the dimension: a click's telemetry
            // breadcrumb records an element's id, and a tag dimension's id
            // holds the tag's name, which is the user's own.
            const headingId = `${sectionId}-${String(index)}`;
            return (
              <section key={d.dimensionId} aria-labelledby={headingId}>
                <h4 id={headingId} className="text-xs font-medium uppercase tracking-wide text-text-secondary">{labelOf(d.dimensionId)}</h4>
                {d.suggestions.length === 0 && (
                  <p className="py-1.5 text-sm text-text-muted">
                    {d.alreadyBudgeted > 0 ? 'Every value that spent in those months already has a budget.' : 'No spend in the last complete months.'}
                  </p>
                )}
                {d.suggestions.length > 0 && <p className="pt-0.5 text-xs text-text-muted">From {monthsLabel(d.months)}.</p>}
                {d.suggestions.length > 0 && (
                  <ul className="divide-y divide-border/60">
                    {d.suggestions.map((s) => {
                      const key = rowKey(d.dimensionId, s.value);
                      const ticked = !unticked.has(key);
                      const amount = amountOf(key, s);
                      return (
                        <SuggestionRow
                          key={key}
                          suggestion={s}
                          ticked={ticked}
                          amount={amount}
                          invalid={ticked && parseMonthlyAmount(amount) === null}
                          onToggle={() => { toggleRow(key); }}
                          onAmount={(value) => { setTyped(prev => new Map(prev).set(key, value)); }}
                        />
                      );
                    })}
                  </ul>
                )}
                {d.suggestions.length > 0 && d.alreadyBudgeted > 0 && (
                  <p className="pt-1 text-xs text-text-muted">
                    {d.alreadyBudgeted === 1 ? '1 value is left out: it already has a budget.' : `${String(d.alreadyBudgeted)} values are left out: they already have a budget.`}
                  </p>
                )}
              </section>
            );
          })}
        </div>
      )}

      {invalid.length > 0 && <p className="text-xs text-negative">Enter an amount above 0 for every ticked row, such as 2500.</p>}
      {chosen.length > room && (
        <p className="text-xs text-negative">
          A workspace holds up to {String(MAX_BUDGETS)} budgets: untick {String(chosen.length - room)} to fit.
        </p>
      )}
      {saveError !== null && (
        <p role="alert" className="rounded-lg border border-negative/50 bg-negative-muted px-3 py-2 text-xs text-negative">
          Couldn&apos;t create the budgets: {saveError}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button type="button" size="sm" onClick={create} disabled={saving || chosen.length === 0 || invalid.length > 0 || chosen.length > room}>
          {saving && 'Creating…'}
          {!saving && (chosen.length === 1 ? 'Create 1 budget' : `Create ${String(chosen.length)} budgets`)}
        </Button>
      </div>
    </TitledModal>
  );
}
