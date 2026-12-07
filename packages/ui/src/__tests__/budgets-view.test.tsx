import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { asDimensionId, asDollars, asTagValue } from '@costgoblin/core/browser';
import type { Budget, BudgetsConfig, DailyCostsParams } from '@costgoblin/core/browser';
import { parseMonthlyAmount } from '../components/budget-editor.js';
import { CostApiProvider } from '../hooks/use-cost-api.js';
import { Budgets } from '../views/budgets.js';
import { FlatDailyApi } from './helpers/flat-daily-api.js';
import { pinDate } from './helpers/pin-date.js';
import { setReducedMotion } from './setup.js';

// Hold the coin-rain loader still (see baselines-view.test.tsx).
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
    expect(chip?.textContent).toBe('Service: EC2, RDS, S3 +2 more');
    expect(chip?.getAttribute('title')).toBe('EC2, RDS, S3, Lambda, DynamoDB');
  });

  it('steps back to a finished month and reports its total, and cannot step past the current month', async () => {
    const flat = api([budget('all', 'Whole company', 3000)]);
    const user = userEvent.setup();
    renderBudgets(flat);
    await within(await card('Whole company')).findByText('Forecast over budget');
    expect(screen.getByRole('button', { name: 'Next month' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: 'This month' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(await screen.findByText('February 2026')).toBeDefined();
    const all = within(await card('Whole company'));
    expect(await all.findByText('Within budget')).toBeDefined();
    expect(all.getByText(/Total/).textContent).toBe('Total $2.8k of $3.0k · $200.00 under budget');
    expect(flat.budgetStatusCalls.at(-1)).toEqual({ month: '2026-02', origin: 'view:budgets' });

    await user.click(screen.getByRole('button', { name: 'This month' }));
    expect(await screen.findByText('March 2026')).toBeDefined();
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

  it.each(['', '0', '-5', 'abc', '1e3', '12.', '.5', '1 000', 'Infinity'])('refuses %j', (typed) => {
    expect(parseMonthlyAmount(typed)).toBeNull();
  });
});
