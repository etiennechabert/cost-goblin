import { useId, useState } from 'react';
import type { Budget, Dimension, DimensionId, FilterMap } from '@costgoblin/core/browser';
import { asDollars, MAX_BUDGET_NAME_LENGTH } from '@costgoblin/core/browser';
import { useCostApi } from '../hooks/use-cost-api.js';
import { FilterBar } from './filter-bar.js';
import { TitledModal } from './titled-modal.js';
import { Button } from './ui/button.js';

const FIELD = 'w-full rounded-md border border-border bg-bg-primary px-3 py-1.5 text-sm text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent';

/** A monthly amount as typed ("12,500", "$3000.50", "€ 3000"), or null when
 *  it is not an amount above zero. A leading currency sign is dropped: the
 *  amount is in the currency the workspace bills in, whatever sign is typed. */
export function parseMonthlyAmount(typed: string): number | null {
  const cleaned = typed.trim().replace(/^\p{Sc}\s*/u, '').replaceAll(',', '');
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const amount = Number(cleaned);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

/** Filters with every emptied dimension dropped: a budget's filter lists at
 *  least one value. */
function withoutEmpty(filters: FilterMap): FilterMap {
  return Object.fromEntries(Object.entries(filters).filter(([, values]) => values !== undefined && values.length > 0));
}

/** The dialog that adds a budget (`initial` null) or edits one. `onSave`
 *  rejects with why a save failed, which the dialog shows and stays open on. */
export function BudgetEditor({ initial, dimensions, onSave, onClose }: Readonly<{
  initial: Budget | null;
  dimensions: readonly Dimension[];
  onSave: (budget: Budget) => Promise<void>;
  onClose: () => void;
}>) {
  const api = useCostApi();
  const nameId = useId();
  const amountId = useId();
  const [name, setName] = useState(initial?.name ?? '');
  const [amount, setAmount] = useState(initial === null ? '' : String(initial.monthlyAmount));
  const [filters, setFilters] = useState<FilterMap>(initial?.filters ?? {});
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const trimmedName = name.trim();
  const parsedAmount = parseMonthlyAmount(amount);
  const nameError = trimmedName.length === 0 ? 'Give the budget a name.' : null;
  const amountError = parsedAmount === null ? 'Enter an amount above 0, such as 2500.' : null;

  function getFilterValues(dimensionId: DimensionId, currentFilters: FilterMap) {
    const plain: Record<string, readonly string[]> = {};
    for (const [id, values] of Object.entries(currentFilters)) if (values !== undefined) plain[id] = values;
    return api.getFilterValues(dimensionId, plain, undefined, undefined, `budgets:filter:${dimensionId}`);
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
      filters: withoutEmpty(filters),
    }).catch((err: unknown) => {
      setSaveError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    });
  }

  return (
    <TitledModal title={initial === null ? 'Add budget' : 'Edit budget'} onClose={onClose} dismissable={!saving}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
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
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-text-secondary">Covers</span>
          <p className="text-xs text-text-muted">
            {Object.keys(withoutEmpty(filters)).length === 0
              ? 'The whole bill. Pick values below to budget a team, an account or a service instead.'
              : 'The spend matching every filter below.'}
          </p>
          {dimensions.length > 0 && (
            <FilterBar dimensions={[...dimensions]} filters={filters} onFilterChange={setFilters} getFilterValues={getFilterValues} />
          )}
        </div>
        {saveError !== null && (
          <p role="alert" className="rounded-lg border border-negative/50 bg-negative-muted px-3 py-2 text-xs text-negative">
            Couldn&apos;t save the budget: {saveError}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" size="sm" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
        </div>
      </form>
    </TitledModal>
  );
}
