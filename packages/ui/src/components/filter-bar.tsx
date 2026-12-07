import { useEffect, useRef, useState } from 'react';
import type { Dimension, DimensionId, FilterMap, TagValue } from '@costgoblin/core/browser';
import { asTagValue } from '@costgoblin/core/browser';
import { EMPTY_VALUE_LABEL, getDimensionId } from '../lib/dimensions.js';
import { focusOnMount } from '../lib/focus-on-mount.js';
import { formatDollars } from './format.js';

interface FilterValue {
  value: string;
  label: string;
  count: number;
}

function filterMapsEqual(a: FilterMap, b: FilterMap): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    const va = a[k as DimensionId];
    const vb = b[k as DimensionId];
    if (va === undefined || vb === undefined) return false;
    if (va.length !== vb.length) return false;
    const sortedA = [...va].sort((x, y) => x.localeCompare(y));
    const sortedB = [...vb].sort((x, y) => x.localeCompare(y));
    for (let i = 0; i < sortedA.length; i++) {
      if (sortedA[i] !== sortedB[i]) return false;
    }
  }
  return true;
}

type DropdownState =
  | { status: 'closed' }
  | { status: 'loading' }
  | { status: 'ready'; values: FilterValue[] }
  | { status: 'error'; error: Error };

interface FilterBarProps {
  dimensions: Dimension[];
  filters: FilterMap;
  onFilterChange: (filters: FilterMap) => void;
  getFilterValues: (dimensionId: DimensionId, currentFilters: FilterMap) => Promise<FilterValue[]>;
  /** Per-dim default values pre-applied on view open. Exposed here so the
   *  filter bar can show a "Reset defaults" affordance once the user's
   *  current selection has drifted away from the defaults. */
  defaults?: FilterMap | undefined;
  /** A picker opened on a dimension with no filter ticks every value. With
   *  this set, applying it with every value still ticked leaves the
   *  dimension unfiltered, where it otherwise becomes a filter listing them
   *  all. For filters that are kept (a budget's): the list would freeze the
   *  values there are today, and leave out the ones that appear later.
   *  "only" on a value still filters on it, also where it is the one value
   *  listed: the rows with no value, and the values the list is cut before,
   *  are not in it, so that filter is not the whole dimension. */
  allTickedIsNoFilter?: boolean | undefined;
  /** Leaving the open picker applies what is ticked in it, where it is
   *  otherwise dropped: a click outside the bar, the focus moving out of it,
   *  or a click on another dimension of it. For a bar inside a form with its
   *  own Save (the budget editor): the click on Save is such a click, and
   *  the values just ticked would be left out of what is saved. Escape,
   *  Cancel and a second click on the picker's own dimension still drop
   *  them. */
  applyOnOutsideClick?: boolean | undefined;
}

export function FilterBar({ dimensions, filters, onFilterChange, getFilterValues, defaults, allTickedIsNoFilter, applyOnOutsideClick }: Readonly<FilterBarProps>) {
  const [openDimId, setOpenDimId] = useState<DimensionId | null>(null);
  const [dropdown, setDropdown] = useState<DropdownState>({ status: 'closed' });
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<readonly string[]>([]);
  // Whether the draft is what "only" left: that one value was asked for by
  // name, which every value being ticked on open was not.
  const [draftIsOnly, setDraftIsOnly] = useState(false);
  const [labelMap, setLabelMap] = useState<Record<string, string>>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);

  const hasActiveFilters = Object.keys(filters).length > 0;
  const defaultsAvailable = defaults !== undefined && Object.keys(defaults).length > 0;
  const matchesDefaults = defaultsAvailable && filterMapsEqual(filters, defaults);
  const canResetDefaults = defaultsAvailable && !matchesDefaults;

  // What a click outside the bar does to the open picker, as of the last
  // render: the listener below is added once and reads it from here.
  const leavePickerRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    leavePickerRef.current = () => {
      if (applyOnOutsideClick === true && openDimId !== null && dropdown.status === 'ready') handleApply(openDimId);
      else handleClose();
    };
  });

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current !== null && !containerRef.current.contains(e.target as Node)) leavePickerRef.current();
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => { document.removeEventListener('mousedown', handleClickOutside); };
  }, []);

  /** The focus moving from the bar to something outside it (Tab to the
   *  form's Save) leaves the open picker as a click there does. A blur with
   *  nowhere to go is not that: the window lost the focus, or the focused
   *  element went away with the picker. */
  function handleFocusLeft(e: React.FocusEvent<HTMLDivElement>) {
    if (applyOnOutsideClick !== true || openDimId === null) return;
    if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) leavePickerRef.current();
  }

  // Escape closes the open picker from anywhere in the bar, not only from the
  // search box: a click on a value leaves the focus on its checkbox. In a
  // dialog (the budget editor) the key would otherwise close the dialog, and
  // drop what was typed in it.
  useEffect(() => {
    if (openDimId === null) return undefined;
    function handleEscape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || !(e.target instanceof Node) || containerRef.current?.contains(e.target) !== true) return;
      setOpenDimId(null);
      setDropdown({ status: 'closed' });
      setSearch('');
    }
    document.addEventListener('keydown', handleEscape);
    return () => { document.removeEventListener('keydown', handleEscape); };
  }, [openDimId]);

  function withoutFilter(dimId: DimensionId, from: FilterMap = filters): FilterMap {
    const next: Partial<Record<DimensionId, readonly TagValue[]>> = {};
    for (const dim of dimensions) {
      const id = getDimensionId(dim);
      if (id === dimId) continue;
      const val = from[id];
      if (val !== undefined) next[id] = val;
    }
    return next;
  }

  /** The filters once what is ticked in `dimId`'s open picker is applied. */
  function filtersWithDraft(dimId: DimensionId): FilterMap {
    const unfiltered = (filters[dimId] ?? []).length === 0;
    const everyValueTicked = dropdown.status === 'ready' && dropdown.values.length === draft.length
      && dropdown.values.every(v => draft.includes(v.value));
    if (draft.length === 0 || (allTickedIsNoFilter === true && unfiltered && everyValueTicked && !draftIsOnly)) {
      return withoutFilter(dimId);
    }
    return { ...filters, [dimId]: draft.map(v => asTagValue(v)) };
  }

  function handleChipClick(dimId: DimensionId) {
    if (openDimId === dimId) {
      setOpenDimId(null);
      setDropdown({ status: 'closed' });
      setSearch('');
      return;
    }

    // Another dimension's picker is still open. Where a click outside the
    // bar applies it, so does moving on to the next dimension: in a form
    // with its own Save, the values ticked for the first would otherwise be
    // left out without a word. The next picker opens on the filters as they
    // are once the first is applied.
    const current = applyOnOutsideClick === true && openDimId !== null && dropdown.status === 'ready'
      ? filtersWithDraft(openDimId)
      : filters;
    if (current !== filters) onFilterChange(current);

    setOpenDimId(dimId);
    setSearch('');
    setDraft([...(current[dimId] ?? [])]);
    setDraftIsOnly(false);
    setDropdown({ status: 'loading' });

    const filtersWithoutThis = withoutFilter(dimId, current);
    const thisRequestId = ++requestIdRef.current;

    const noActiveFilter = current[dimId] === undefined || current[dimId].length === 0;
    getFilterValues(dimId, filtersWithoutThis).then(
      (values) => {
        if (thisRequestId !== requestIdRef.current) return;
        const newLabels: Record<string, string> = {};
        for (const v of values) newLabels[v.value] = v.label;
        setLabelMap(prev => ({ ...prev, ...newLabels }));
        const sorted = [...values].sort((a, b) => b.count - a.count);
        if (noActiveFilter) setDraft(sorted.map(v => v.value));
        setDropdown({ status: 'ready', values: sorted });
      },
      (err: unknown) => {
        if (thisRequestId !== requestIdRef.current) return;
        setDropdown({
          status: 'error',
          error: err instanceof Error ? err : new Error(String(err)),
        });
      },
    );
  }

  /** Closes the open picker when the filter it edits was just cleared from
   *  the bar (`cleared`: that dimension, or `all`), where leaving the picker
   *  applies what is ticked in it: the ticks are the filter as it was, and
   *  the next click outside would put the cleared filter back. */
  function closePickerOfCleared(cleared: DimensionId | 'all') {
    if (applyOnOutsideClick === true && openDimId !== null && (cleared === 'all' || cleared === openDimId)) handleClose();
  }

  function handleClearFilter(dimId: DimensionId, e: React.MouseEvent) {
    e.stopPropagation();
    onFilterChange(withoutFilter(dimId));
    closePickerOfCleared(dimId);
  }

  function handleClearFilterKey(dimId: DimensionId, e: React.KeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.stopPropagation();
    onFilterChange(withoutFilter(dimId));
    closePickerOfCleared(dimId);
  }

  function handleApply(dimId: DimensionId) {
    onFilterChange(filtersWithDraft(dimId));
    setOpenDimId(null);
    setDropdown({ status: 'closed' });
    setSearch('');
  }

  function handleClose() {
    setOpenDimId(null);
    setDropdown({ status: 'closed' });
    setSearch('');
  }

  /** A change to the draft other than "only". */
  function changeDraft(next: (prev: readonly string[]) => readonly string[]) {
    setDraft(next);
    setDraftIsOnly(false);
  }

  function toggleValue(value: string) {
    changeDraft(prev => prev.includes(value) ? prev.filter(v => v !== value) : [...prev, value]);
  }

  function handleOnly(value: string) {
    setDraft([value]);
    setDraftIsOnly(true);
  }

  function handleClearAll() {
    onFilterChange({});
    closePickerOfCleared('all');
  }

  function handleResetDefaults() {
    if (defaults === undefined) return;
    onFilterChange(defaults);
    closePickerOfCleared('all');
  }

  function chipLabel(dim: Dimension, active: readonly TagValue[] | undefined): string {
    if (active === undefined || active.length === 0) return dim.label;
    if (active.length === 1) {
      const first = active[0];
      if (first === undefined) return dim.label;
      return `${dim.label}: ${first === '' ? EMPTY_VALUE_LABEL : (labelMap[first] ?? first)}`;
    }
    return `${dim.label} \u00b7 ${String(active.length)}`;
  }

  return (
    <div ref={containerRef} onBlur={handleFocusLeft} className="relative flex flex-wrap items-center gap-2">
      {dimensions.map((dim) => {
        const dimId = getDimensionId(dim);
        const activeValues = filters[dimId];
        const isActive = activeValues !== undefined && activeValues.length > 0;
        const isOpen = openDimId === dimId;

        const filteredValues =
          dropdown.status === 'ready'
            ? dropdown.values.filter((v) =>
                search.length === 0 || v.label.toLowerCase().includes(search.toLowerCase()),
              )
            : [];

        return (
          <div key={dimId} className="relative">
            <div
              className={[
                'flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                isActive
                  ? 'border-accent bg-accent-muted text-accent'
                  : 'border-border bg-bg-tertiary/30 text-text-secondary hover:border-border hover:text-text-primary',
              ].join(' ')}
            >
              <button
                type="button"
                onClick={() => { handleChipClick(dimId); }}
                className="bg-transparent border-none p-0 text-inherit font-inherit cursor-pointer"
              >
                {chipLabel(dim, activeValues)}
              </button>
              {isActive && (
                <button
                  type="button"
                  aria-label={`Clear ${dim.label} filter`}
                  onClick={(e) => { handleClearFilter(dimId, e); }}
                  onKeyDown={(e) => { handleClearFilterKey(dimId, e); }}
                  className="ml-0.5 rounded-full p-0.5 hover:bg-accent-muted"
                >
                  ×
                </button>
              )}
            </div>

            {isOpen && (
              <div data-filter-picker="" className="absolute left-0 top-full z-50 mt-1 w-72 rounded-lg border border-border bg-bg-secondary shadow-lg">
                <div className="border-b border-border p-2">
                  <input
                    ref={focusOnMount}
                    type="text"
                    value={search}
                    placeholder={`Search ${dim.label}…`}
                    onChange={(e) => { setSearch(e.target.value); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') handleClose();
                      if (e.key === 'Enter') handleApply(dimId);
                    }}
                    className="w-full rounded border border-border bg-bg-primary px-2 py-1 text-xs text-text-primary outline-none focus:border-accent"
                  />
                </div>

                <div className="max-h-60 overflow-y-auto">
                  {dropdown.status === 'loading' && (
                    <div className="flex items-center justify-center gap-2 py-6 text-xs text-text-secondary">
                      <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-border border-t-accent" />
                      <span>Loading…</span>
                    </div>
                  )}

                  {dropdown.status === 'error' && (
                    <div className="px-3 py-4 text-xs text-negative">
                      Failed to load values
                    </div>
                  )}

                  {dropdown.status === 'ready' && filteredValues.length === 0 && (
                    <div className="px-3 py-4 text-xs text-text-muted">
                      No values found
                    </div>
                  )}

                  {dropdown.status === 'ready' && filteredValues.map((item) => {
                    const checked = draft.includes(item.value);
                    return (
                      <label
                        key={item.value}
                        className={[
                          'group flex items-center justify-between gap-2 px-3 py-1.5 text-xs cursor-pointer select-none',
                          checked ? 'bg-accent-muted/50 text-text-primary' : 'text-text-secondary hover:bg-bg-tertiary',
                        ].join(' ')}
                      >
                        <span className="flex items-center gap-2 min-w-0 flex-1">
                          <input
                            type="checkbox"
                            className="accent-accent shrink-0"
                            checked={checked}
                            onChange={() => { toggleValue(item.value); }}
                            aria-label={item.label}
                          />
                          <span className="truncate">{item.label}</span>
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleOnly(item.value); }}
                            className="text-text-muted hover:text-accent opacity-0 group-hover:opacity-100 text-[10px] font-medium uppercase tracking-wide"
                          >
                            only
                          </button>
                          <span className="text-text-muted tabular-nums">{formatDollars(item.count)}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between border-t border-border p-2 gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => { changeDraft(() => []); }}
                      className="text-xs text-text-secondary hover:text-accent"
                      disabled={draft.length === 0}
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => { changeDraft(prev => [...new Set([...prev, ...filteredValues.map(v => v.value)])]); }}
                      className="text-xs text-text-secondary hover:text-accent"
                      disabled={filteredValues.every(v => draft.includes(v.value))}
                    >
                      All
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleClose}
                      className="rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-bg-tertiary"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => { handleApply(dimId); }}
                      className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-bg-primary hover:bg-accent/90"
                    >
                      Apply
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {hasActiveFilters && (
        <button
          type="button"
          onClick={handleClearAll}
          className="rounded-full px-3 py-1 text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
        >
          Clear all
        </button>
      )}
      {canResetDefaults && (
        <button
          type="button"
          onClick={handleResetDefaults}
          className="rounded-full px-3 py-1 text-xs text-text-secondary underline-offset-2 hover:text-text-primary hover:underline"
        >
          Reset defaults
        </button>
      )}
    </div>
  );
}
