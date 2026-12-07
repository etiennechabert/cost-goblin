import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Budget, Dimension, DimensionId, FilterMap } from '@costgoblin/core/browser';
import { asDollars, DEFAULT_LAG_DAYS, MAX_BUDGET_NAME_LENGTH } from '@costgoblin/core/browser';
import { useCostApi } from '../hooks/use-cost-api.js';
import { EMPTY_VALUE_LABEL, getDimensionId } from '../lib/dimensions.js';
import { lastNDaysRange } from './date-range-picker.js';
import { FilterBar } from './filter-bar.js';
import { TitledModal } from './titled-modal.js';
import { Button } from './ui/button.js';

const FIELD = 'w-full rounded-md border border-border bg-bg-primary px-3 py-1.5 text-sm text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent';

/** How far back the filter pickers look for a dimension's values. Asked
 *  without a range, the values are read from every billing period on disk,
 *  which no rollup serves. */
const FILTER_VALUES_DAYS = 90;

/** A monthly amount as typed ("12,500", "$3000.50", "€ 3000"), or null when
 *  it is not an amount above zero. A leading currency sign is dropped: the
 *  amount is in the currency the workspace bills in, whatever sign is typed.
 *  A comma counts only where it groups thousands: "2500,50" is a decimal
 *  comma, and dropping it would read 250050. */
export function parseMonthlyAmount(typed: string): number | null {
  const cleaned = typed.trim().replace(/^\p{Sc}\s*/u, '');
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(cleaned)) return null;
  const amount = Number(cleaned.replaceAll(',', ''));
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

/** The filters of the dimensions `keep` accepts. */
function pickFilters(filters: FilterMap, keep: (dimensionId: string) => boolean): FilterMap {
  return Object.fromEntries(Object.entries(filters).filter(([id]) => keep(id)));
}

/** Filters with every emptied dimension dropped: a budget's filter lists at
 *  least one value. */
function withoutEmpty(filters: FilterMap): FilterMap {
  return Object.fromEntries(Object.entries(filters).filter(([, values]) => values !== undefined && values.length > 0));
}

/** A filter on a dimension the filter bar has no chip for, with the button
 *  that takes it out. The button is named "Remove <dimension>" by reference
 *  to the row's text, not with an `aria-label`: a click's telemetry
 *  breadcrumb records that attribute, and a tag's name is the user's own. */
function UnlistedFilter({ dimensionId, values, onRemove }: Readonly<{
  dimensionId: string;
  values: readonly string[];
  onRemove: () => void;
}>) {
  const nameId = useId();
  const buttonId = useId();
  return (
    <li className="flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-xs text-text-secondary">
      <span className="min-w-0 flex-1 break-words">
        <span id={nameId} className="font-medium text-text-primary">{dimensionId}</span>
        {': '}
        {values.map(v => (v === '' ? EMPTY_VALUE_LABEL : v)).join(', ')}
        <span className="block text-text-muted">This dimension is turned off or no longer exists.</span>
      </span>
      <Button id={buttonId} type="button" variant="ghost" size="sm" aria-labelledby={`${buttonId} ${nameId}`} onClick={onRemove}>
        Remove
      </Button>
    </li>
  );
}

/** The dialog that adds a budget (`initial` null) or edits one. `dimensions`
 *  are the ones a filter can be picked on, null until they are known.
 *  `onSave` rejects with why a save failed, which the dialog shows and stays
 *  open on. */
export function BudgetEditor({ initial, dimensions, onSave, onClose }: Readonly<{
  initial: Budget | null;
  dimensions: readonly Dimension[] | null;
  onSave: (budget: Budget) => Promise<void>;
  onClose: () => void;
}>) {
  const api = useCostApi();
  const formId = useId();
  const nameId = useId();
  const amountId = useId();
  const [name, setName] = useState(initial?.name ?? '');
  const [amount, setAmount] = useState(initial === null ? '' : String(initial.monthlyAmount));
  const [filters, setFilters] = useState<FilterMap>(initial?.filters ?? {});
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const filterAreaRef = useRef<HTMLDivElement>(null);

  const trimmedName = name.trim();
  const parsedAmount = parseMonthlyAmount(amount);
  const nameError = trimmedName.length === 0 ? 'Give the budget a name.' : null;
  const amountError = parsedAmount === null ? 'Enter an amount above 0, such as 2500.' : null;

  // The filter bar has a chip for each dimension it is given, and rebuilds the
  // filters from those chips when one is cleared. A budget can also filter on
  // a dimension it is not given: one turned off, or removed, since the budget
  // was saved. Those are kept apart, listed under the bar, and stay until
  // removed there: a budget filtering on a removed dimension can't be read
  // (a save keeps the filter it already had, and adds none), so there has to
  // be a way to take the filter out.
  const offeredIds = useMemo(() => new Set((dimensions ?? []).map(d => String(getDimensionId(d)))), [dimensions]);
  const activeFilters = withoutEmpty(filters);
  const unlisted = dimensions === null ? [] : Object.entries(activeFilters).filter(([id]) => !offeredIds.has(id));

  function changeListedFilters(next: FilterMap): void {
    setFilters(prev => ({ ...pickFilters(prev, id => !offeredIds.has(id)), ...next }));
  }

  // Escape with a filter picker open closes the picker, which the filter bar
  // does itself: from the search box, and from a value's checkbox, where a
  // click leaves the focus. The dialog listens for Escape too, on the document
  // and in the capture phase, and would close with it, dropping what was
  // typed. A listener on the window runs before the dialog's: marking the key
  // handled there keeps the dialog open, and the key still reaches the bar.
  useEffect(() => {
    function keepDialogOpen(event: KeyboardEvent): void {
      const { target } = event;
      const area = filterAreaRef.current;
      if (event.key !== 'Escape' || area === null || !(target instanceof Node) || !area.contains(target)) return;
      if (area.querySelector('[data-filter-picker]') !== null) event.preventDefault();
    }
    globalThis.addEventListener('keydown', keepDialogOpen, true);
    return () => { globalThis.removeEventListener('keydown', keepDialogOpen, true); };
  }, []);

  function getFilterValues(dimensionId: DimensionId, currentFilters: FilterMap) {
    const plain: Record<string, readonly string[]> = {};
    for (const [id, values] of Object.entries(currentFilters)) if (values !== undefined) plain[id] = values;
    // The same "last N days" as the dashboards: through the newest day the
    // cost scope's freshness lag allows.
    return api.getCostScope().then(({ lagDays }) => api.getFilterValues(
      dimensionId, plain, lastNDaysRange(FILTER_VALUES_DAYS, lagDays ?? DEFAULT_LAG_DAYS), undefined, `budgets:filter:${dimensionId}`,
    ));
  }

  function submit(event: React.SyntheticEvent): void {
    event.preventDefault();
    setSubmitted(true);
    if (nameError !== null || parsedAmount === null || saving) return;
    setSaving(true);
    setSaveError(null);
    onSave({
      id: initial?.id ?? crypto.randomUUID(),
      name: trimmedName,
      monthlyAmount: asDollars(parsedAmount),
      filters: activeFilters,
    }).catch((err: unknown) => {
      setSaveError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    });
  }

  return (
    <TitledModal title={initial === null ? 'Add budget' : 'Edit budget'} onClose={onClose} dismissable={!saving}>
      <form id={formId} onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <div className="flex flex-col gap-1">
          <label htmlFor={nameId} className="text-xs font-medium text-text-secondary">Name</label>
          <input
            id={nameId}
            className={FIELD}
            value={name}
            maxLength={MAX_BUDGET_NAME_LENGTH}
            placeholder="Payments team"
            aria-invalid={submitted && nameError !== null}
            onChange={(e) => { setName(e.target.value); }}
          />
          {submitted && nameError !== null && <p className="text-xs text-negative">{nameError}</p>}
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={amountId} className="text-xs font-medium text-text-secondary">Monthly amount</label>
          <input
            id={amountId}
            className={`${FIELD} tabular-nums`}
            value={amount}
            inputMode="decimal"
            placeholder="2500"
            aria-invalid={submitted && amountError !== null}
            onChange={(e) => { setAmount(e.target.value); }}
          />
          {submitted && amountError !== null && <p className="text-xs text-negative">{amountError}</p>}
        </div>
      </form>
      {/* Outside the form: a filter picker's checkboxes are inputs, and Enter
          on an input of a form submits it. The budget would be saved while
          the picker is still open, without the values being picked. */}
      <div ref={filterAreaRef} className="flex flex-col gap-1">
        <span className="text-xs font-medium text-text-secondary">Covers</span>
        <p className="text-xs text-text-muted">
          {Object.keys(activeFilters).length === 0
            ? 'The whole bill. Pick values below to budget a team, an account or a service instead.'
            : 'The spend matching every filter below.'}
        </p>
        {dimensions !== null && dimensions.length > 0 && (
          <FilterBar
            dimensions={[...dimensions]}
            filters={pickFilters(filters, id => offeredIds.has(id))}
            onFilterChange={changeListedFilters}
            getFilterValues={getFilterValues}
            allTickedIsNoFilter
            applyOnOutsideClick
          />
        )}
        {unlisted.length > 0 && (
          <ul className="mt-1 flex flex-col gap-1">
            {unlisted.map(([id, values]) => (
              <UnlistedFilter
                key={id}
                dimensionId={id}
                values={values ?? []}
                onRemove={() => { setFilters(prev => pickFilters(prev, other => other !== id)); }}
              />
            ))}
          </ul>
        )}
      </div>
      {saveError !== null && (
        <p role="alert" className="rounded-lg border border-negative/50 bg-negative-muted px-3 py-2 text-xs text-negative">
          Couldn&apos;t save the budget: {saveError}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button type="submit" form={formId} size="sm" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
      </div>
    </TitledModal>
  );
}
