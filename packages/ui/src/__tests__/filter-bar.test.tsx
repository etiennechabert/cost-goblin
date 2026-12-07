import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, it, expect, vi } from 'vitest';
import type { Dimension, DimensionId, FilterMap } from '@costgoblin/core/browser';
import { asDimensionId, asTagValue } from '@costgoblin/core/browser';
import { FilterBar } from '../components/filter-bar.js';

const dimensions: Dimension[] = [
  { name: asDimensionId('account'), label: 'Account', field: 'account_id', displayField: 'account_name' },
  { name: asDimensionId('service'), label: 'Service', field: 'service' },
  { tagName: 'team', label: 'Team', concept: 'owner', normalize: 'lowercase-kebab', aliases: {} },
];

function renderFilterBar(overrides?: Partial<{
  filters: FilterMap;
  onFilterChange: (filters: FilterMap) => void;
  getFilterValues: (dimensionId: DimensionId, currentFilters: FilterMap) => Promise<{ value: string; label: string; count: number }[]>;
  allTickedIsNoFilter: boolean;
}>) {
  const onFilterChange = overrides?.onFilterChange ?? vi.fn();
  const getFilterValues = overrides?.getFilterValues ?? (() => Promise.resolve([
    { value: 'platform', label: 'platform', count: 42300 },
    { value: 'data', label: 'data', count: 31750 },
    { value: 'growth', label: 'growth', count: 18900 },
  ]));

  return {
    onFilterChange,
    getFilterValues,
    ...render(
      <FilterBar
        dimensions={dimensions}
        filters={overrides?.filters ?? {}}
        onFilterChange={onFilterChange}
        getFilterValues={getFilterValues}
        allTickedIsNoFilter={overrides?.allTickedIsNoFilter}
      />,
    ),
  };
}

afterEach(cleanup);

describe('FilterBar', () => {
  it('renders dimension chips', () => {
    renderFilterBar();
    expect(screen.getByText('Account')).toBeDefined();
    expect(screen.getByText('Service')).toBeDefined();
    expect(screen.getByText('Team')).toBeDefined();
  });

  it('clicking a chip opens dropdown with loading then values', async () => {
    let resolveValues: ((v: { value: string; label: string; count: number }[]) => void) | undefined;
    const delayedGetFilterValues = () =>
      new Promise<{ value: string; label: string; count: number }[]>((resolve) => {
        resolveValues = resolve;
      });

    renderFilterBar({ getFilterValues: delayedGetFilterValues });

    const user = userEvent.setup();
    await user.click(screen.getByText('Team'));

    expect(screen.getByText(/Loading/)).toBeDefined();

    if (resolveValues !== undefined) {
      resolveValues([
        { value: 'platform', label: 'platform', count: 42300 },
        { value: 'data', label: 'data', count: 31750 },
        { value: 'growth', label: 'growth', count: 18900 },
      ]);
    }

    await waitFor(() => {
      expect(screen.getByText('platform')).toBeDefined();
    });
    expect(screen.getByText('data')).toBeDefined();
    expect(screen.getByText('growth')).toBeDefined();
  });

  it('values in dropdown show formatted dollar amounts', async () => {
    renderFilterBar();

    const user = userEvent.setup();
    await user.click(screen.getByText('Team'));

    await waitFor(() => {
      expect(screen.getByText('platform')).toBeDefined();
    });

    expect(screen.getByText('$42.3k')).toBeDefined();
    expect(screen.getByText('$31.8k')).toBeDefined();
    expect(screen.getByText('$18.9k')).toBeDefined();
  });

  it('focuses the search box when the dropdown opens, and never pulls focus back', async () => {
    renderFilterBar();

    const user = userEvent.setup();
    await user.click(screen.getByText('Team'));
    const search = screen.getByPlaceholderText(/^Search Team/);
    expect(document.activeElement).toBe(search);

    await waitFor(() => {
      expect(screen.getByText('platform')).toBeDefined();
    });
    // Toggling a value re-renders the dropdown; focus stays where the user put it.
    await user.click(screen.getByText('platform'));
    expect(document.activeElement).not.toBe(search);
  });

  it('"All" adds the values matching the search and keeps the ones it hides', async () => {
    const onFilterChange = vi.fn<(filters: FilterMap) => void>();
    renderFilterBar({ onFilterChange });

    const user = userEvent.setup();
    await user.click(screen.getByText('Team'));
    await waitFor(() => {
      expect(screen.getByText('platform')).toBeDefined();
    });
    await user.click(screen.getByText('Clear'));
    await user.click(screen.getByText('platform'));
    await user.type(screen.getByPlaceholderText(/^Search Team/), 'da');

    // Same count (1 selected, 1 visible) but `data` isn't selected yet.
    const all = screen.getByRole('button', { name: 'All' });
    expect(all).toHaveProperty('disabled', false);
    await user.click(all);
    expect(all).toHaveProperty('disabled', true);
    await user.click(screen.getByText('Apply'));

    const picked = onFilterChange.mock.calls[0]?.[0]?.[asDimensionId('tag_team')] ?? [];
    expect([...picked].sort()).toEqual([asTagValue('data'), asTagValue('platform')]);
  });

  it('unchecking a value and clicking Apply excludes it', async () => {
    const onFilterChange = vi.fn();
    renderFilterBar({ onFilterChange });

    const user = userEvent.setup();
    await user.click(screen.getByText('Team'));

    await waitFor(() => {
      expect(screen.getByText('platform')).toBeDefined();
    });

    // All start checked when no filter active; uncheck platform to exclude it
    await user.click(screen.getByText('platform'));
    await user.click(screen.getByText('Apply'));

    expect(onFilterChange).toHaveBeenCalledOnce();
    const callArg = onFilterChange.mock.calls[0]?.[0] as FilterMap;
    expect(callArg[asDimensionId('tag_team')]).toEqual([asTagValue('data'), asTagValue('growth')]);
  });

  it('unchecking multiple values excludes all of them', async () => {
    const onFilterChange = vi.fn();
    renderFilterBar({ onFilterChange });

    const user = userEvent.setup();
    await user.click(screen.getByText('Team'));

    await waitFor(() => {
      expect(screen.getByText('platform')).toBeDefined();
    });

    await user.click(screen.getByText('platform'));
    await user.click(screen.getByText('data'));
    await user.click(screen.getByText('Apply'));

    expect(onFilterChange).toHaveBeenCalledOnce();
    const callArg = onFilterChange.mock.calls[0]?.[0] as FilterMap;
    expect(callArg[asDimensionId('tag_team')]).toEqual([asTagValue('growth')]);
  });

  it('"Only" button selects just that value', async () => {
    const onFilterChange = vi.fn();
    renderFilterBar({
      onFilterChange,
      filters: { [asDimensionId('tag_team')]: [asTagValue('platform'), asTagValue('data')] },
    });

    const user = userEvent.setup();
    await user.click(screen.getByText(/Team/));

    await waitFor(() => {
      expect(screen.getByText('platform')).toBeDefined();
    });

    const onlyButtons = screen.getAllByText('only');
    const secondOnly = onlyButtons[1];
    expect(secondOnly).toBeDefined();
    if (secondOnly === undefined) return;
    await user.click(secondOnly);
    await user.click(screen.getByText('Apply'));

    expect(onFilterChange).toHaveBeenCalledOnce();
    const callArg = onFilterChange.mock.calls[0]?.[0] as FilterMap;
    expect(callArg[asDimensionId('tag_team')]).toEqual([asTagValue('data')]);
  });

  it('active filter shows value and clear button', () => {
    const filters: FilterMap = { [asDimensionId('tag_team')]: [asTagValue('platform')] };
    renderFilterBar({ filters });

    expect(screen.getByText('Team: platform')).toBeDefined();
    expect(screen.getByLabelText('Clear Team filter')).toBeDefined();
  });

  it('names an empty value (none): the rows with no value, as clicked on a widget', () => {
    const filters: FilterMap = { [asDimensionId('tag_team')]: [asTagValue('')] };
    renderFilterBar({ filters });

    expect(screen.getByText('Team: (none)')).toBeDefined();
    expect(screen.getByLabelText('Clear Team filter')).toBeDefined();
  });

  it('multi-value badge shows count', () => {
    const filters: FilterMap = { [asDimensionId('tag_team')]: [asTagValue('platform'), asTagValue('data')] };
    renderFilterBar({ filters });

    expect(screen.getByText('Team \u00b7 2')).toBeDefined();
  });

  it('escape key closes dropdown', async () => {
    renderFilterBar();

    const user = userEvent.setup();
    await user.click(screen.getByText('Team'));

    await waitFor(() => {
      expect(screen.getByText('platform')).toBeDefined();
    });

    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByText('platform')).toBeNull();
    });
  });

  it('escape closes the dropdown from a value too, without applying what was ticked', async () => {
    const { onFilterChange } = renderFilterBar();
    const user = userEvent.setup();
    await user.click(screen.getByText('Team'));
    // Unticking a value leaves the focus on its checkbox, not in the search box.
    await user.click(await screen.findByRole('checkbox', { name: 'data' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByText('platform')).toBeNull();
    expect(onFilterChange).not.toHaveBeenCalled();
  });

  it("drops what was ticked when another dimension's picker is opened, unless a click outside applies", async () => {
    // A dashboard's bar applies on Apply only (the budget editor's sets
    // applyOnOutsideClick; see budgets-view.test.tsx).
    const { onFilterChange } = renderFilterBar();
    const user = userEvent.setup();
    await user.click(screen.getByText('Team'));
    await user.click(await screen.findByRole('checkbox', { name: 'data' }));
    await user.click(screen.getByText('Service'));
    expect(await screen.findByPlaceholderText('Search Service…')).toBeDefined();
    expect(onFilterChange).not.toHaveBeenCalled();
  });

  it('with allTickedIsNoFilter, filters on the one value listed when "only" asked for it, not when it was left ticked', async () => {
    // One team is tagged: the rows with no team are not in the list, so a
    // filter on that team is not the whole dimension.
    const onFilterChange = vi.fn<(filters: FilterMap) => void>();
    renderFilterBar({
      onFilterChange,
      getFilterValues: () => Promise.resolve([{ value: 'platform', label: 'platform', count: 42300 }]),
      allTickedIsNoFilter: true,
    });
    const user = userEvent.setup();
    await user.click(screen.getByText('Team'));
    await screen.findByRole('checkbox', { name: 'platform' });
    await user.click(screen.getByText('Apply'));
    expect(onFilterChange).toHaveBeenLastCalledWith({});

    await user.click(screen.getByText('Team'));
    await screen.findByRole('checkbox', { name: 'platform' });
    await user.click(screen.getByText('only'));
    await user.click(screen.getByText('Apply'));
    expect(onFilterChange).toHaveBeenLastCalledWith({ [asDimensionId('tag_team')]: [asTagValue('platform')] });

    // Unticking and ticking it again is every value ticked, as on open.
    await user.click(screen.getByText('Team'));
    await user.click(await screen.findByText('only'));
    await user.click(screen.getByRole('checkbox', { name: 'platform' }));
    await user.click(screen.getByRole('checkbox', { name: 'platform' }));
    await user.click(screen.getByText('Apply'));
    expect(onFilterChange).toHaveBeenLastCalledWith({});
  });
});
