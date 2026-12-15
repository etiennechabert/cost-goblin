import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asDimensionId, asDollars, asTagValue } from '@costgoblin/core/browser';
import type { Budget, BudgetMonthStatus, BudgetsConfig, BudgetStatusParams, BudgetStatusResult, DailyCostsParams } from '@costgoblin/core/browser';
import { parseMonthlyAmount } from '../components/budget-editor.js';
import { CostApiProvider } from '../hooks/use-cost-api.js';
import { Budgets } from '../views/budgets.js';
import { findBurndownSubtitle } from './helpers/burndown.js';
import { FlatDailyApi } from './helpers/flat-daily-api.js';
import { pinDate } from './helpers/pin-date.js';
import { setReducedMotion } from './setup.js';

// Hold the coin-rain loader still (see packages/plugins/src/baselines/ui/__tests__/baselines-view.test.tsx).
beforeEach(() => {
  setReducedMotion(true);
});

const TEAM = asDimensionId('tag_team');

function budget(id: string, name: string, monthlyAmount: number, team?: string): Budget {
  return { id, name, monthlyAmount: asDollars(monthlyAmount), filters: team === undefined ? {} : { [TEAM]: [asTagValue(team)] } };
}

/** $100 a day for the bill, $20 for the payments team, through March 13. */
function api(budgets: readonly Budget[]): FlatDailyApi {
  const dailyTotal = (params: DailyCostsParams): number => (Object.keys(params.filters).length > 0 ? 20 : 100);
  const flat = new FlatDailyApi('2026-03-13', dailyTotal);
  flat.budgets = { budgets };
  return flat;
}

function renderBudgets(flat: FlatDailyApi) {
  return render(<CostApiProvider value={flat}><Budgets /></CostApiProvider>);
}

const card = async (name: string): Promise<HTMLElement> => {
  const heading = await screen.findByRole('heading', { name });
  const item = heading.closest('li');
  if (item === null) throw new Error(`no card for ${name}`);
  return item;
};

describe('Budgets page', () => {
  // Lag 2 days: the newest readable day is March 13.
  pinDate('2026-03-15T12:00:00Z');

  it('shows each budget with its spend, forecast and standing for the current month', async () => {
    const flat = api([budget('all', 'Whole company', 3000), budget('pay', 'Payments', 700, 'payments'), budget('tight', 'Tight', 1000)]);
    renderBudgets(flat);
    expect(await screen.findByText('March 2026')).toBeDefined();

    // 13 days at $100, 18 left: $3,100 against $3,000.
    const all = within(await card('Whole company'));
    expect(await all.findByText('Forecast over budget')).toBeDefined();
    expect(all.getByText('Whole bill')).toBeDefined();
    expect(all.getByText(/Spent/).textContent).toBe('Spent $1.3k of $3.0k · Forecast $3.1k ($100.00 over budget) · Likely $3.1k to $3.1k');

    // 13 days at $20, 18 left: $620 against $700.
    const pay = within(await card('Payments'));
    expect(await pay.findByText('On track')).toBeDefined();
    expect(pay.getByText('Team:')).toBeDefined();
    expect(pay.getByText(/Spent/).textContent).toContain('Spent $260.00 of $700.00 · Forecast $620.00 ($80.00 under budget)');

    expect(await within(await card('Tight')).findByText('Over budget')).toBeDefined();
    expect(screen.getByText(/Data through Mar 13\./)).toBeDefined();
    expect(flat.budgetStatusCalls).toEqual([{ month: '2026-03', origin: 'view:budgets' }]);
  });

  it('names the first values of a long filter and counts the rest', async () => {
    const services = ['EC2', 'RDS', 'S3', 'Lambda', 'DynamoDB'].map(asTagValue);
    const flat = api([{ id: 'svc', name: 'Core services', monthlyAmount: asDollars(700), filters: { [asDimensionId('service')]: services } }]);
    renderBudgets(flat);
    const chip = (await within(await card('Core services')).findByText('Service:')).parentElement;
    const all = chip?.querySelector('[data-testid="budget-scope-values"]');
    // The whole list is the chip's hover text: no attribute holds the values.
    expect(all?.textContent).toBe('EC2, RDS, S3, Lambda, DynamoDB');
    expect(chip?.textContent).toBe(`Service: EC2, RDS, S3 +2 more${all?.textContent ?? ''}`);
    expect(chip?.getAttribute('title')).toBeNull();
  });

  it('steps back to a finished month and reports its total, and cannot step past the current month', async () => {
    const flat = api([budget('all', 'Whole company', 3000)]);
    const cancel = vi.spyOn(flat, 'cancelPendingQueries');
    const user = userEvent.setup();
    renderBudgets(flat);
    await within(await card('Whole company')).findByText('Forecast over budget');
    expect(screen.getByRole('button', { name: 'Next month' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: 'This month' })).toBeNull();
    expect(cancel).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(await screen.findByText('February 2026')).toBeDefined();
    // The month left behind is a chain of queries in main: it is cancelled.
    expect(cancel).toHaveBeenCalledTimes(1);
    const all = within(await card('Whole company'));
    expect(await all.findByText('Within budget')).toBeDefined();
    expect(all.getByText(/Total/).textContent).toBe('Total $2.8k of $3.0k · $200.00 under budget');
    expect(flat.budgetStatusCalls.at(-1)).toEqual({ month: '2026-02', origin: 'view:budgets' });

    await user.click(screen.getByRole('button', { name: 'This month' }));
    expect(await screen.findByText('March 2026')).toBeDefined();
  });

  it('says why a budget is at risk, and draws the likely range past the budget on its meter', async () => {
    /** Days that vary: the high end of the likely range is $4.5k. */
    class WideRangeApi extends FlatDailyApi {
      override async queryBudgetStatus(params: BudgetStatusParams): Promise<BudgetStatusResult> {
        const result = await super.queryBudgetStatus(params);
        return {
          ...result,
          statuses: result.statuses.map((s) => {
            if (s.status.kind !== 'forecast' || s.status.forecast.status !== 'projected') return s;
            const status: BudgetMonthStatus = { ...s.status, standing: 'at-risk', forecast: { ...s.status.forecast, high: asDollars(4500) } };
            return { ...s, status };
          }),
        };
      }
    }
    const flat = new WideRangeApi('2026-03-13');
    flat.budgets = { budgets: [budget('all', 'Whole company', 3500)] };
    renderBudgets(flat);
    const all = within(await card('Whole company'));
    const chip = await all.findByText('At risk');
    // The rule behind the chip, for whoever points at it.
    expect(chip.getAttribute('title')).toBe('The forecast fits the budget, but the high end of the likely range does not.');
    // $1,300 spent, $3,100 forecast, $3,500 budget: the forecast fits, its high end does not.
    expect(all.getByText(/^At risk:/).textContent)
      .toBe('At risk: the forecast fits, but the month could end as high as $4.5k, which is $1.0k over the budget.');
    const range = (await card('Whole company')).querySelector<HTMLElement>('[data-testid="budget-meter-range"]');
    // The meter's scale is the high end plus 8%.
    expect(Number.parseFloat(range?.style.width ?? '')).toBeCloseTo(100 / 1.08, 3);
  });

  it('gives no reason line to a budget that is on track, and no range past its forecast', async () => {
    const flat = api([budget('pay', 'Payments', 700, 'payments')]);
    renderBudgets(flat);
    const pay = within(await card('Payments'));
    expect((await pay.findByText('On track')).getAttribute('title')).toBe('Even the high end of the likely range fits the budget.');
    expect(pay.queryByText(/^At risk:/)).toBeNull();
    expect((await card('Payments')).querySelector('[data-testid="budget-meter-range"]')).toBeNull();
  });

  it('deletes the ticked budgets in one save', async () => {
    const flat = api([budget('all', 'Whole company', 3000), budget('pay', 'Payments', 700, 'payments'), budget('tight', 'Tight', 1000)]);
    const user = userEvent.setup();
    renderBudgets(flat);
    await card('Tight');
    await user.click(screen.getByRole('button', { name: 'Select' }));
    // Picking budgets: each card has a checkbox in place of its own buttons.
    expect(screen.queryByRole('button', { name: 'Delete Payments' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add budget' })).toBeNull();
    const selected = screen.getByRole('group', { name: 'Selected budgets' });
    expect(within(selected).getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true);

    await user.click(screen.getByRole('checkbox', { name: 'Payments' }));
    await user.click(screen.getByRole('checkbox', { name: 'Tight' }));
    expect(within(selected).getByText('2 selected')).toBeDefined();
    await user.click(within(selected).getByRole('button', { name: 'Select all' }));
    expect(within(selected).getByText('3 selected')).toBeDefined();
    await user.click(within(selected).getByRole('button', { name: 'Select none' }));
    expect(within(selected).getByText('0 selected')).toBeDefined();
    await user.click(screen.getByRole('checkbox', { name: 'Payments' }));
    await user.click(screen.getByRole('checkbox', { name: 'Tight' }));

    await user.click(within(selected).getByRole('button', { name: 'Delete' }));
    const confirm = within(await screen.findByRole('dialog', { name: 'Delete 2 budgets?' }));
    expect(flat.savedBudgets).toEqual([]);
    await user.click(confirm.getByRole('button', { name: 'Delete' }));
    await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
    expect(flat.savedBudgets[0]?.budgets.map(b => b.id)).toEqual(['all']);
    // Back to the list as it was, with one card.
    expect(await screen.findByRole('button', { name: 'Select' })).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'Payments' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete Whole company' })).toBeDefined();
  });

  it('keeps the budgets ticked when the delete is refused, and leaves the picking with Done', async () => {
    class RefusingApi extends FlatDailyApi {
      override saveBudgets(): Promise<void> {
        return Promise.reject(new Error("Error invoking remote method 'budgets:save': Error: disk full"));
      }
    }
    const flat = new RefusingApi('2026-03-13');
    flat.budgets = { budgets: [budget('all', 'Whole company', 3000), budget('tight', 'Tight', 1000)] };
    const user = userEvent.setup();
    renderBudgets(flat);
    await card('Tight');
    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('checkbox', { name: 'Tight' }));
    await user.click(within(screen.getByRole('group', { name: 'Selected budgets' })).getByRole('button', { name: 'Delete' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Delete 1 budget?' })).getByRole('button', { name: 'Delete' }));
    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't delete the budgets:");
    expect(screen.getByRole('checkbox', { name: 'Tight' })).toHaveProperty('checked', true);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete Tight' })).toBeDefined();
  });

  it("opens a budget's month as a pacing chart over its scope, with the budget as a line", async () => {
    const flat = api([budget('all', 'Whole company', 3000), budget('pay', 'Payments', 700, 'payments')]);
    const user = userEvent.setup();
    renderBudgets(flat);
    await card('Payments');
    await user.click(screen.getByRole('button', { name: 'Chart Payments' }));

    // The budget's own card, then its chart; the other budgets are a click back.
    expect(await screen.findByText('Spend against the budget')).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'Whole company' })).toBeNull();
    expect(await within(await card('Payments')).findByText('On track')).toBeDefined();
    // $20 a day for the team: $260 through March 13, $620 by the 31st, against $700.
    expect(await findBurndownSubtitle('Projected $620.00 · $80.00 under')).toBeDefined();
    expect(flat.rangeOf('widget:burndown')).toEqual({ start: '2026-03-01', end: '2026-03-13' });
    expect(flat.rangeOf('widget:burndown/prev')).toEqual({ start: '2026-02-01', end: '2026-02-28' });
    expect(flat.forecastCalls).toEqual([
      { dateRange: { start: '2026-03-01', end: '2026-03-31' }, filters: { tag_team: ['payments'] }, origin: 'widget:burndown/forecast' },
    ]);

    // A month that is over is charted whole, as its total.
    await user.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(await findBurndownSubtitle('Total $560.00 · $140.00 under')).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'All budgets' }));
    expect(await screen.findByRole('heading', { name: 'Whole company' })).toBeDefined();
    expect(screen.queryByText('Spend against the budget')).toBeNull();
  });

  it("opens the chart from the budget's name too, and returns to the list when that budget is deleted", async () => {
    const flat = api([budget('all', 'Whole company', 3000), budget('pay', 'Payments', 700, 'payments')]);
    const user = userEvent.setup();
    renderBudgets(flat);
    await user.click(within(await card('Payments')).getByRole('button', { name: 'Payments' }));
    expect(await screen.findByText('Spend against the budget')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Delete Payments' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Delete "Payments"?' })).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('heading', { name: 'Whole company' })).toBeDefined();
    expect(screen.queryByText('Spend against the budget')).toBeNull();
  });

  it('adds a budget: validates the form, saves the whole list, and shows the new card', async () => {
    const flat = api([]);
    const user = userEvent.setup();
    renderBudgets(flat);
    expect(await screen.findByText('No budgets yet')).toBeDefined();
    // No budgets, no status query.
    expect(flat.budgetStatusCalls).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add budget' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByText('Give the budget a name.')).toBeDefined();
    expect(dialog.getByText('Enter an amount above 0, such as 2500.')).toBeDefined();
    expect(flat.savedBudgets).toEqual([]);

    await user.type(dialog.getByLabelText('Name'), '  Platform  ');
    await user.type(dialog.getByLabelText('Monthly amount'), '2,500');
    await user.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
    const saved = flat.savedBudgets[0]?.budgets ?? [];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: 'Platform', monthlyAmount: 2500, filters: {} });
    expect(saved[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    expect(await within(await card('Platform')).findByText('Forecast over budget')).toBeDefined();
  });

  it('edits a budget in place, keeping its id, its filters and the other budgets', async () => {
    const flat = api([budget('all', 'Whole company', 3000), budget('pay', 'Payments', 700, 'payments')]);
    const user = userEvent.setup();
    renderBudgets(flat);
    await user.click(await screen.findByRole('button', { name: 'Edit Payments' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit budget' }));
    const amount = dialog.getByLabelText('Monthly amount');
    expect(amount).toHaveProperty('value', '700');
    await user.clear(amount);
    await user.type(amount, '500');
    await user.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
    expect(flat.savedBudgets[0]).toEqual({ budgets: [budget('all', 'Whole company', 3000), budget('pay', 'Payments', 500, 'payments')] });
    // $620 forecast against the new $500.
    expect(await within(await card('Payments')).findByText('Forecast over budget')).toBeDefined();
  });

  it('keeps the dialog open with the reason when a save is refused', async () => {
    class RefusingApi extends FlatDailyApi {
      override saveBudgets(): Promise<void> {
        return Promise.reject(new Error("Error invoking remote method 'budgets:save': Error: Budget 'Platform' filters on unknown dimension 'tag_nope'."));
      }
    }
    const flat = new RefusingApi('2026-03-13');
    const user = userEvent.setup();
    renderBudgets(flat);
    await screen.findByText('No budgets yet');
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Add budget' }));
    await user.type(dialog.getByLabelText('Name'), 'Platform');
    await user.type(dialog.getByLabelText('Monthly amount'), '100');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    expect((await dialog.findByRole('alert')).textContent).toContain("filters on unknown dimension 'tag_nope'");
    expect(dialog.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', false);
    expect(screen.getByText('No budgets yet')).toBeDefined();
  });

  describe('filter pickers in the dialog', () => {
    class TeamsApi extends FlatDailyApi {
      readonly filterRanges: ({ start: string; end: string } | undefined)[] = [];
      readonly filterCalls: { dimensionId: string | undefined; filters: Record<string, readonly string[]> | undefined }[] = [];
      override getFilterValues(dimensionId?: string, filters?: Record<string, readonly string[]>, dateRange?: { start: string; end: string }) {
        this.filterRanges.push(dateRange);
        this.filterCalls.push({ dimensionId, filters });
        return Promise.resolve([{ value: 'payments', label: 'payments', count: 500 }, { value: 'search', label: 'search', count: 100 }]);
      }
    }

    /** The Add budget dialog with a name and an amount typed: a budget a submit would save. */
    async function completeDialog(flat: TeamsApi, user: ReturnType<typeof userEvent.setup>) {
      renderBudgets(flat);
      await screen.findByText('No budgets yet');
      await user.click(screen.getByRole('button', { name: 'Add budget' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Add budget' }));
      await user.type(dialog.getByLabelText('Name'), 'Teams');
      await user.type(dialog.getByLabelText('Monthly amount'), '900');
      return dialog;
    }

    it('does not save the budget on Enter while a value of a picker has the focus', async () => {
      const flat = new TeamsApi('2026-03-13');
      const user = userEvent.setup();
      const dialog = await completeDialog(flat, user);
      await user.click(dialog.getByRole('button', { name: 'Team' }));
      // Unticking a value leaves the focus on its checkbox. Enter there would
      // submit a form the picker sat in, with the pick not applied yet.
      await user.click(await dialog.findByRole('checkbox', { name: 'search' }));
      await user.keyboard('{Enter}');
      expect(flat.savedBudgets).toEqual([]);

      await user.click(dialog.getByRole('button', { name: 'Apply' }));
      await user.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
      expect(flat.savedBudgets[0]?.budgets[0]).toMatchObject({ name: 'Teams', monthlyAmount: 900, filters: { tag_team: ['payments'] } });
      // The values were not read from every billing period on disk: from the
      // 90 days up to the newest day the freshness lag allows.
      expect(flat.filterRanges).toEqual([{ start: '2025-12-13', end: '2026-03-13' }]);
    });

    it('saves the values ticked in a picker that is still open when Save is clicked', async () => {
      const flat = new TeamsApi('2026-03-13');
      const user = userEvent.setup();
      const dialog = await completeDialog(flat, user);
      await user.click(dialog.getByRole('button', { name: 'Team' }));
      await user.click(await dialog.findByRole('checkbox', { name: 'search' }));
      // Straight to Save, without the picker's own Apply: the click lands
      // outside the picker, which used to drop what was ticked in it.
      await user.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
      expect(flat.savedBudgets[0]?.budgets[0]?.filters).toEqual({ tag_team: ['payments'] });
    });

    it('saves the values ticked in a picker the focus left for Save, with no click', async () => {
      const flat = new TeamsApi('2026-03-13');
      const user = userEvent.setup();
      const dialog = await completeDialog(flat, user);
      await user.click(dialog.getByRole('button', { name: 'Team' }));
      const search = await dialog.findByRole('checkbox', { name: 'search' });
      search.focus();
      await user.keyboard(' ');
      // From the keyboard there is no click outside the bar: Tab takes the
      // focus on to Save, and Enter submits.
      const save = dialog.getByRole('button', { name: 'Save' });
      act(() => { save.focus(); });
      expect(screen.queryByPlaceholderText('Search Team…')).toBeNull();
      await user.keyboard('{Enter}');
      await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
      expect(flat.savedBudgets[0]?.budgets[0]?.filters).toEqual({ tag_team: ['payments'] });
    });

    it("saves the values ticked in a picker left for another dimension's", async () => {
      const flat = new TeamsApi('2026-03-13');
      const user = userEvent.setup();
      const dialog = await completeDialog(flat, user);
      await user.click(dialog.getByRole('button', { name: 'Team' }));
      await user.click(await dialog.findByRole('checkbox', { name: 'search' }));
      // On to the next dimension without the picker's own Apply: the click is
      // inside the bar, and used to drop what was ticked for the team.
      await user.click(dialog.getByRole('button', { name: 'Service' }));
      expect(await dialog.findByPlaceholderText('Search Service…')).toBeDefined();
      expect(dialog.getByRole('button', { name: 'Team: payments' })).toBeDefined();
      // The next picker lists its values under the filter just applied.
      await waitFor(() => { expect(flat.filterCalls.at(-1)).toEqual({ dimensionId: 'service', filters: { tag_team: ['payments'] } }); });
      await user.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
      // The service picker was left untouched, with every value ticked: no filter.
      expect(flat.savedBudgets[0]?.budgets[0]?.filters).toEqual({ tag_team: ['payments'] });
    });

    it('keeps a filter cleared while its picker was open out of what Save writes', async () => {
      const flat = new TeamsApi('2026-03-13');
      flat.budgets = { budgets: [budget('pay', 'Payments', 700, 'payments')] };
      const user = userEvent.setup();
      renderBudgets(flat);
      await user.click(await screen.findByRole('button', { name: 'Edit Payments' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit budget' }));
      // The picker opens with the budget's team ticked. Clearing the filter
      // from its chip leaves nothing of the picker to apply: the click on
      // Save used to put the team back.
      await user.click(dialog.getByRole('button', { name: 'Team: payments' }));
      await dialog.findByRole('checkbox', { name: 'payments' });
      await user.click(dialog.getByRole('button', { name: 'Clear Team filter' }));
      expect(screen.queryByPlaceholderText('Search Team…')).toBeNull();
      await user.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
      expect(flat.savedBudgets[0]?.budgets[0]?.filters).toEqual({});
    });

    it('drops what was ticked in a picker left with Escape', async () => {
      const flat = new TeamsApi('2026-03-13');
      const user = userEvent.setup();
      const dialog = await completeDialog(flat, user);
      await user.click(dialog.getByRole('button', { name: 'Team' }));
      await user.click(await dialog.findByRole('checkbox', { name: 'search' }));
      await user.keyboard('{Escape}');
      await user.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
      expect(flat.savedBudgets[0]?.budgets[0]?.filters).toEqual({});
    });

    it('keeps a budget for the whole bill when a picker is applied with every value still ticked', async () => {
      const flat = new TeamsApi('2026-03-13');
      const user = userEvent.setup();
      const dialog = await completeDialog(flat, user);
      await user.click(dialog.getByRole('button', { name: 'Team' }));
      // An unfiltered dimension opens with every value ticked. Saved as a
      // list, today's teams would be the budget, and a new team outside it.
      await dialog.findByRole('checkbox', { name: 'search' });
      await user.click(dialog.getByRole('button', { name: 'Apply' }));
      await user.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
      expect(flat.savedBudgets[0]?.budgets[0]?.filters).toEqual({});
    });

    it('closes the picker, not the dialog, on Escape in the picker', async () => {
      const flat = new TeamsApi('2026-03-13');
      const user = userEvent.setup();
      const dialog = await completeDialog(flat, user);
      await user.click(dialog.getByRole('button', { name: 'Team' }));
      await user.type(dialog.getByPlaceholderText('Search Team…'), 'pay{Escape}');
      expect(screen.queryByPlaceholderText('Search Team…')).toBeNull();
      expect(dialog.getByLabelText('Name')).toHaveProperty('value', 'Teams');
      // The same from a value: unticking one leaves the focus on its checkbox.
      await user.click(dialog.getByRole('button', { name: 'Team' }));
      await user.click(await dialog.findByRole('checkbox', { name: 'search' }));
      await user.keyboard('{Escape}');
      expect(screen.queryByPlaceholderText('Search Team…')).toBeNull();
      expect(dialog.getByLabelText('Name')).toHaveProperty('value', 'Teams');
      expect(dialog.getByText(/^The whole bill\./)).toBeDefined();
      // With no picker open, Escape closes the dialog as before.
      await user.type(dialog.getByLabelText('Name'), '{Escape}');
      await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    });
  });

  it('lists a filter on a dimension the filter bar does not offer, keeps it, and removes it on request', async () => {
    const gone = asDimensionId('tag_gone');
    const stale: Budget = { id: 'old', name: 'Old scope', monthlyAmount: asDollars(700), filters: { [gone]: [asTagValue('x')], [TEAM]: [asTagValue('payments')] } };
    const flat = api([stale]);
    const user = userEvent.setup();
    renderBudgets(flat);
    await user.click(await screen.findByRole('button', { name: 'Edit Old scope' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit budget' }));
    expect((await dialog.findByText('This dimension is turned off or no longer exists.')).parentElement?.textContent).toContain('tag_gone: x');

    // Clearing a filter of the bar leaves the other one in place.
    await user.click(dialog.getByRole('button', { name: 'Clear Team filter' }));
    expect(dialog.getByText('The spend matching every filter below.')).toBeDefined();
    await user.click(dialog.getByRole('button', { name: 'Remove tag_gone' }));
    expect(dialog.getByText(/^The whole bill\./)).toBeDefined();
    expect(dialog.queryByText('This dimension is turned off or no longer exists.')).toBeNull();

    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => { expect(flat.savedBudgets).toEqual([{ budgets: [{ ...stale, filters: {} }] }]); });
  });

  it('deletes a budget after a confirmation', async () => {
    const flat = api([budget('all', 'Whole company', 3000), budget('pay', 'Payments', 700, 'payments')]);
    const user = userEvent.setup();
    renderBudgets(flat);
    await user.click(await screen.findByRole('button', { name: 'Delete Payments' }));
    const confirm = within(await screen.findByRole('dialog', { name: 'Delete "Payments"?' }));
    await user.click(confirm.getByRole('button', { name: 'Cancel' }));
    expect(flat.savedBudgets).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Delete Payments' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Delete "Payments"?' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => { expect(flat.savedBudgets).toEqual([{ budgets: [budget('all', 'Whole company', 3000)] }]); });
    await waitFor(() => { expect(screen.queryByRole('heading', { name: 'Payments' })).toBeNull(); });
  });

  it('works a delete out from what the delete before it left, when that one is still being saved', async () => {
    /** A save that goes through when the test lets it. */
    class SlowSaveApi extends FlatDailyApi {
      readonly releases: (() => void)[] = [];
      override saveBudgets(config: BudgetsConfig): Promise<void> {
        return new Promise<void>((resolve) => { this.releases.push(resolve); }).then(() => super.saveBudgets(config));
      }
    }
    const flat = new SlowSaveApi('2026-03-13');
    flat.budgets = { budgets: [budget('all', 'Whole company', 3000), budget('pay', 'Payments', 700, 'payments'), budget('tight', 'Tight', 1000)] };
    const user = userEvent.setup();
    renderBudgets(flat);
    await user.click(await screen.findByRole('button', { name: 'Delete Payments' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Delete "Payments"?' })).getByRole('button', { name: 'Delete' }));
    // Payments is still listed while its delete is being saved. Worked out
    // from that list, the next delete would write Payments back.
    await user.click(screen.getByRole('button', { name: 'Delete Tight' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Delete "Tight"?' })).getByRole('button', { name: 'Delete' }));
    // One save at a time: the second starts once the first went through.
    await waitFor(() => { expect(flat.releases).toHaveLength(1); });
    flat.releases[0]?.();
    await waitFor(() => { expect(flat.releases).toHaveLength(2); });
    flat.releases[1]?.();
    await waitFor(() => { expect(flat.savedBudgets).toHaveLength(2); });
    expect(flat.savedBudgets.map(saved => saved.budgets.map(b => b.id))).toEqual([['all', 'tight'], ['all']]);
    await waitFor(() => { expect(screen.getAllByTestId('budget-card')).toHaveLength(1); });
  });

  it('reports a budgets.yaml that does not load, and loads it on retry', async () => {
    class BrokenOnceApi extends FlatDailyApi {
      attempts = 0;
      override getBudgets(): Promise<BudgetsConfig> {
        this.attempts += 1;
        return this.attempts === 1
          ? Promise.reject(new Error("Error invoking remote method 'budgets:get': Error: budgets[0].monthlyAmount must be a number"))
          : super.getBudgets();
      }
    }
    const flat = new BrokenOnceApi('2026-03-13');
    flat.budgets = { budgets: [budget('all', 'Whole company', 3000)] };
    const user = userEvent.setup();
    renderBudgets(flat);
    expect((await screen.findByRole('alert')).textContent).toContain('budgets[0].monthlyAmount must be a number');
    expect(screen.getByRole('button', { name: 'Add budget' })).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByRole('heading', { name: 'Whole company' })).toBeDefined();
  });

  it('reports a month that cannot be read once, above the cards', async () => {
    class UnreadableMonthApi extends FlatDailyApi {
      override queryBudgetStatus(): Promise<BudgetStatusResult> {
        return Promise.reject(new Error("Error invoking remote method 'budgets:status': Error: The query engine stopped unexpectedly"));
      }
    }
    const flat = new UnreadableMonthApi('2026-03-13');
    flat.budgets = { budgets: [budget('all', 'Whole company', 3000), budget('pay', 'Payments', 700, 'payments')] };
    renderBudgets(flat);
    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't read March 2026: Error invoking remote method 'budgets:status': Error: The query engine stopped unexpectedly");
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getAllByTestId('budget-card')).toHaveLength(2);
  });

  it("shows one budget's read error on its own card", async () => {
    class OneBadApi extends FlatDailyApi {
      override queryDailyCosts(params?: DailyCostsParams) {
        if (params !== undefined && Object.keys(params.filters).length > 0) return Promise.reject(new Error('Unknown dimension: tag_team'));
        return super.queryDailyCosts(params);
      }
    }
    const flat = new OneBadApi('2026-03-13');
    flat.budgets = { budgets: [budget('pay', 'Payments', 700, 'payments'), budget('all', 'Whole company', 3000)] };
    renderBudgets(flat);
    expect((await within(await card('Payments')).findByRole('alert')).textContent).toBe("Couldn't read this budget: Unknown dimension: tag_team");
    expect(await within(await card('Whole company')).findByText('Forecast over budget')).toBeDefined();
  });
});

describe('Suggest budgets', () => {
  // Lag 2 days: the newest readable day is March 13, so the complete months
  // are February, January and December.
  pinDate('2026-03-15T12:00:00Z');

  /** What each service and team cost in a month: the same every month,
   *  except that S3 did not exist before February. */
  class HistoryApi extends FlatDailyApi {
    readonly valueCalls: { dimensionId: string; start: string }[] = [];
    override getFilterValues(dimensionId?: string, _filters?: Record<string, readonly string[]>, dateRange?: { start: string; end: string }) {
      const start = dateRange?.start ?? '';
      this.valueCalls.push({ dimensionId: dimensionId ?? '', start });
      const row = (value: string, count: number) => ({ value, label: value, count });
      if (dimensionId === 'tag_team') return Promise.resolve([row('payments', 400), row('search', 90)]);
      return Promise.resolve([row('EC2', 1200), row('RDS', 87.3), ...(start === '2026-02-01' ? [row('S3', 300)] : []), row('', 55)]);
    }
  }

  async function openSuggestions(flat: FlatDailyApi, user: ReturnType<typeof userEvent.setup>) {
    renderBudgets(flat);
    // The button waits for the budgets and the dimensions to be read.
    const open = await screen.findByRole('button', { name: 'Suggest budgets' });
    await waitFor(() => { expect(open).toHaveProperty('disabled', false); });
    await user.click(open);
    return within(await screen.findByRole('dialog', { name: 'Suggest budgets' }));
  }

  it('proposes a budget per service from the last three complete months and creates the ticked ones', async () => {
    const flat = new HistoryApi('2026-03-13');
    flat.budgets = { budgets: [budget('all', 'Whole company', 3000)] };
    const user = userEvent.setup();
    const dialog = await openSuggestions(flat, user);

    // Service is picked to start with: the average month plus 10%, rounded up.
    expect(await dialog.findByText('From Dec, Jan and Feb 2026.')).toBeDefined();
    expect(dialog.getByRole('textbox', { name: 'Monthly budget for EC2' })).toHaveProperty('value', '1400');
    // S3 cost $300 in one of the three months: $100 a month.
    expect(dialog.getByRole('textbox', { name: 'Monthly budget for S3' })).toHaveProperty('value', '110');
    expect(dialog.getByRole('textbox', { name: 'Monthly budget for RDS' })).toHaveProperty('value', '97');
    expect(flat.valueCalls).toEqual([
      { dimensionId: 'service', start: '2026-02-01' },
      { dimensionId: 'service', start: '2026-01-01' },
      { dimensionId: 'service', start: '2025-12-01' },
    ]);

    // Untick one, change an amount, add the teams.
    await user.click(dialog.getByRole('checkbox', { name: 'RDS' }));
    const ec2 = dialog.getByRole('textbox', { name: 'Monthly budget for EC2' });
    await user.clear(ec2);
    await user.type(ec2, '1,500');
    await user.click(dialog.getByRole('button', { name: 'Team' }));
    await dialog.findByRole('checkbox', { name: 'payments' });
    await user.click(dialog.getByRole('button', { name: 'Create 4 budgets' }));

    await waitFor(() => { expect(flat.savedBudgets).toHaveLength(1); });
    expect(flat.savedBudgets[0]?.budgets.map(b => ({ name: b.name, monthlyAmount: b.monthlyAmount, filters: b.filters }))).toEqual([
      { name: 'Whole company', monthlyAmount: 3000, filters: {} },
      { name: 'EC2', monthlyAmount: 1500, filters: { service: ['EC2'] } },
      { name: 'S3', monthlyAmount: 110, filters: { service: ['S3'] } },
      { name: 'payments', monthlyAmount: 440, filters: { tag_team: ['payments'] } },
      { name: 'search', monthlyAmount: 99, filters: { tag_team: ['search'] } },
    ]);
    // The dialog closed on the new cards.
    expect(screen.queryByRole('dialog', { name: 'Suggest budgets' })).toBeNull();
    expect(await card('EC2')).toBeDefined();
  });

  it('leaves out a value that already has a budget, and refuses an amount that is not one', async () => {
    const flat = new HistoryApi('2026-03-13');
    flat.budgets = { budgets: [{ id: 'ec2', name: 'Compute', monthlyAmount: asDollars(2000), filters: { [asDimensionId('service')]: [asTagValue('EC2')] } }] };
    const user = userEvent.setup();
    const dialog = await openSuggestions(flat, user);
    await dialog.findByRole('checkbox', { name: 'S3' });
    expect(dialog.queryByRole('checkbox', { name: 'EC2' })).toBeNull();
    expect(dialog.getByText('1 value is left out: it already has a budget.')).toBeDefined();

    const s3 = dialog.getByRole('textbox', { name: 'Monthly budget for S3' });
    await user.clear(s3);
    await user.type(s3, '110,5');
    expect(dialog.getByText('Enter an amount above 0 for every ticked row, such as 2500.')).toBeDefined();
    expect(dialog.getByRole('button', { name: 'Create 2 budgets' })).toHaveProperty('disabled', true);
    // Unticking the row takes its amount out of the way.
    await user.click(dialog.getByRole('checkbox', { name: 'S3' }));
    expect(dialog.getByRole('button', { name: 'Create 1 budget' })).toHaveProperty('disabled', false);
  });

  it('averages only the months the workspace holds whole', async () => {
    /** Billing data that starts on `firstDay`. */
    class LateStartApi extends HistoryApi {
      constructor(private readonly firstDay: string) { super('2026-03-13'); }
      override async queryDailyCosts(params?: DailyCostsParams) {
        const result = await super.queryDailyCosts(params);
        return { ...result, days: result.days.filter(d => d.date >= this.firstDay) };
      }
    }
    // Synced from January 16: January is half a month, December is not there.
    const flat = new LateStartApi('2026-01-16');
    const user = userEvent.setup();
    const dialog = await openSuggestions(flat, user);
    expect(await dialog.findByText('From Feb 2026.')).toBeDefined();
    // S3's $300 of February, not a third of it.
    expect(dialog.getByRole('textbox', { name: 'Monthly budget for S3' })).toHaveProperty('value', '330');
    expect(flat.valueCalls).toEqual([{ dimensionId: 'service', start: '2026-02-01' }]);
  });

  it('holds a month to its end when a later day has data, even if its last day had no spend', async () => {
    /** Billing data with no spend on February 28. */
    class QuietLastDayApi extends HistoryApi {
      override async queryDailyCosts(params?: DailyCostsParams) {
        const result = await super.queryDailyCosts(params);
        return { ...result, days: result.days.filter(d => d.date !== '2026-02-28') };
      }
    }
    // March has data: February was held to its end.
    const held = await openSuggestions(new QuietLastDayApi('2026-03-13'), userEvent.setup());
    expect(await held.findByText('From Dec, Jan and Feb 2026.')).toBeDefined();
  });

  it('leaves out a month the billing data stops inside', async () => {
    // Last synced on February 20: no later day says February was held whole.
    const flat = new HistoryApi('2026-02-20');
    const dialog = await openSuggestions(flat, userEvent.setup());
    expect(await dialog.findByText('From Dec and Jan 2026.')).toBeDefined();
    expect(flat.valueCalls).toEqual([
      { dimensionId: 'service', start: '2026-01-01' },
      { dimensionId: 'service', start: '2025-12-01' },
    ]);
  });

  it('proposes nothing while the workspace holds no complete month', async () => {
    class FirstWeeksApi extends HistoryApi {
      override async queryDailyCosts(params?: DailyCostsParams) {
        const result = await super.queryDailyCosts(params);
        return { ...result, days: result.days.filter(d => d.date >= '2026-02-10') };
      }
    }
    const flat = new FirstWeeksApi('2026-03-13');
    const user = userEvent.setup();
    const dialog = await openSuggestions(flat, user);
    expect(await dialog.findByText(/needs one complete month of billing data/)).toBeDefined();
    expect(flat.valueCalls).toEqual([]);
    expect(dialog.getByRole('button', { name: 'Create 0 budgets' })).toHaveProperty('disabled', true);
  });

  it('shows why the budgets could not be created and stays open', async () => {
    class RefusingApi extends HistoryApi {
      override saveBudgets(): Promise<void> {
        return Promise.reject(new Error("Error invoking remote method 'budgets:save': Error: disk full"));
      }
    }
    const user = userEvent.setup();
    const dialog = await openSuggestions(new RefusingApi('2026-03-13'), user);
    await user.click(await dialog.findByRole('button', { name: 'Create 3 budgets' }));
    expect((await dialog.findByRole('alert')).textContent).toContain('disk full');
    expect(dialog.getByRole('button', { name: 'Create 3 budgets' })).toHaveProperty('disabled', false);
  });

  it('names the months an average is over, not a month that holds no spend', async () => {
    // A workspace whose history starts in January: December is read and
    // holds nothing, so the averages are over two months, not three.
    class ShortHistoryApi extends HistoryApi {
      override getFilterValues(dimensionId?: string, filters?: Record<string, readonly string[]>, dateRange?: { start: string; end: string }) {
        const values = super.getFilterValues(dimensionId, filters, dateRange);
        return dateRange?.start === '2025-12-01' ? Promise.resolve([]) : values;
      }
    }
    const dialog = await openSuggestions(new ShortHistoryApi('2026-03-13'), userEvent.setup());
    expect(await dialog.findByText('From Jan and Feb 2026.')).toBeDefined();
    expect(dialog.queryByText('From Dec, Jan and Feb 2026.')).toBeNull();
    // $1,200 in each of the two months, plus 10%, rounded up.
    expect(dialog.getByRole('textbox', { name: 'Monthly budget for EC2' })).toHaveProperty('value', '1400');
  });

  it('says so when the past months hold no spend, and when no dimension is picked', async () => {
    const user = userEvent.setup();
    // The mock's own getFilterValues answers no values.
    const dialog = await openSuggestions(new FlatDailyApi('2026-03-13'), user);
    expect(await dialog.findByText('No spend in the last complete months.')).toBeDefined();
    expect(dialog.getByRole('button', { name: 'Create 0 budgets' })).toHaveProperty('disabled', true);
    await user.click(dialog.getByRole('button', { name: 'Service' }));
    expect(dialog.getByText('No dimension picked yet.')).toBeDefined();
  });
});

describe('parseMonthlyAmount', () => {
  it.each([
    ['2500', 2500],
    [' 2,500.50 ', 2500.5],
    ['$1,000,000', 1_000_000],
    ['€ 3000', 3000],
    ['0.5', 0.5],
  ])('reads %s', (typed, amount) => {
    expect(parseMonthlyAmount(typed)).toBe(amount);
  });

  // A comma that groups no thousands is a decimal comma: dropped, "2500,50"
  // would read 250050.
  it.each(['', '0', '-5', 'abc', '1e3', '12.', '.5', '1 000', 'Infinity', '2500,50', '1,5', '2.500,50', '12,34,567', ',500'])('refuses %j', (typed) => {
    expect(parseMonthlyAmount(typed)).toBeNull();
  });
});
