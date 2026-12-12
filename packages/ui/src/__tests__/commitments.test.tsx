import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_COMMITMENT_TOTALS, asDateString, asDollars } from '@costgoblin/core/browser';
import type { CommitmentsResult } from '@costgoblin/core/browser';
import { CostApiProvider } from '../hooks/use-cost-api.js';
import { PaletteProvider } from '../hooks/use-palette.js';
import { MOCK_MIXED_PROVIDER_CONFIG, MockCostApi } from '../__fixtures__/mock-api.js';
import { MOCK_ENDED_RESERVATION, MOCK_RESERVATION, MOCK_SAVINGS_PLAN, mockCommitmentCoverageResult, mockCommitmentUsageResult, mockCommitmentsResult } from '../__fixtures__/commitments.js';
import { Commitments } from '../views/commitments.js';
import { HourlyApi } from './helpers/hourly-api.js';
import { pinDate } from './helpers/pin-date.js';

function renderCommitments(api = new MockCostApi()) {
  const user = userEvent.setup();
  return {
    api,
    user,
    ...render(
      <CostApiProvider value={api}>
        <PaletteProvider>
          <Commitments />
        </PaletteProvider>
      </CostApiProvider>,
    ),
  };
}

/** The tile headed `label`: its value and detail line. */
function tile(label: string): HTMLElement {
  return screen.getByRole('group', { name: label });
}

async function loaded(): Promise<void> {
  await waitFor(() => { expect(tile('Effective savings rate')).toBeDefined(); });
}

function withOverview(change: (base: CommitmentsResult) => CommitmentsResult): MockCostApi {
  const api = new MockCostApi();
  vi.spyOn(api, 'queryCommitments').mockImplementation(params => Promise.resolve(change(mockCommitmentsResult(params.dateRange))));
  return api;
}

afterEach(cleanup);

describe('Commitments', () => {
  pinDate('2026-03-20T12:00:00Z');

  it('asks for the picked range by day, capped by nothing of its own', async () => {
    const api = new MockCostApi();
    const overview = vi.spyOn(api, 'queryCommitments');
    const coverage = vi.spyOn(api, 'queryCommitmentCoverage');
    renderCommitments(api);
    await loaded();
    // The default window: the 30 days ending at the freshness lag (2 days).
    const dateRange = { start: '2026-02-16', end: '2026-03-18' };
    expect(overview).toHaveBeenCalledWith({ dateRange, granularity: 'daily', origin: 'commitments:overview' });
    await waitFor(() => {
      expect(coverage).toHaveBeenCalledWith({ dateRange, groupBy: 'service', origin: 'commitments:coverage:service' });
    });
  });

  it('buckets the charts by the week or month picked, over the whole weeks or months', async () => {
    const api = new MockCostApi();
    const overview = vi.spyOn(api, 'queryCommitments');
    const { user } = renderCommitments(api);
    await loaded();
    // No provider here syncs the hourly files: there is no hour to bucket by.
    expect(screen.getByRole('button', { name: 'Hourly' })).toHaveProperty('disabled', true);

    await user.click(screen.getByRole('button', { name: 'Weekly' }));
    await waitFor(() => {
      expect(overview).toHaveBeenLastCalledWith({ dateRange: { start: '2026-02-16', end: '2026-03-22' }, granularity: 'weekly', origin: 'commitments:overview' });
    });
    await user.click(screen.getByRole('button', { name: 'Monthly' }));
    await waitFor(() => {
      expect(overview).toHaveBeenLastCalledWith({ dateRange: { start: '2026-02-01', end: '2026-03-31' }, granularity: 'monthly', origin: 'commitments:overview' });
    });
  });

  // A commitment is used or lost by the hour: where the hourly files are
  // synced, the series can be read off them.
  it('reads the series by the hour when Hourly is picked, the coverage and the days unchanged', async () => {
    const api = new HourlyApi();
    const overview = vi.spyOn(api, 'queryCommitments');
    const coverage = vi.spyOn(api, 'queryCommitmentCoverage');
    const cancel = vi.spyOn(api, 'cancelPendingQueries');
    const { user } = renderCommitments(api);
    await loaded();
    const charts = (): HTMLElement => {
      const grid = screen.getByRole('region', { name: 'Commitment cost' }).parentElement;
      if (grid === null) throw new Error('the charts have no container');
      return grid;
    };
    expect(charts().className).toContain('xl:grid-cols-2');

    // Hourly is offered once the config says a provider syncs the hourly files.
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Hourly' })).toHaveProperty('disabled', false); });
    await user.click(screen.getByRole('button', { name: 'Hourly' }));
    // Feb 16 is inside the 30 days of hourly files: the range stays.
    const dateRange = { start: '2026-02-16', end: '2026-03-18' };
    await waitFor(() => {
      expect(overview).toHaveBeenLastCalledWith({ dateRange, granularity: 'hourly', origin: 'commitments:overview' });
    });
    // The bars are the hours read, labelled as hours, one chart above the other.
    await waitFor(() => {
      const chart = screen.getByRole('region', { name: 'Commitment cost' });
      expect(within(chart).getByText('Mar 1 00:00')).toBeDefined();
      expect(within(chart).getByText('Mar 1 01:00')).toBeDefined();
    });
    expect(charts().className).not.toContain('xl:grid-cols-2');
    // The same days: the coverage split is not read again, and nothing is cancelled.
    expect(coverage).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
  });

  // A cancel is for queries a new range replaces. One the page does not
  // refetch after would only spend useQuery's retries.
  it('stops the old range\'s queries, and none when the same range is picked again', async () => {
    const api = new MockCostApi();
    const cancel = vi.spyOn(api, 'cancelPendingQueries');
    const { user } = renderCommitments(api);
    await loaded();

    // Closed, the picker shows its range's name once; open, the preset too.
    await user.click(screen.getByRole('button', { name: 'Last 30 days' }));
    const preset = screen.getAllByRole('button', { name: 'Last 30 days' }).at(-1);
    if (preset === undefined) throw new Error('no Last 30 days preset');
    await user.click(preset);
    await loaded();
    expect(cancel).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Last 30 days' }));
    await user.click(screen.getByRole('button', { name: 'Last 90 days' }));
    await waitFor(() => { expect(cancel).toHaveBeenCalledOnce(); });
  });

  it('derives the five headline figures from the totals', async () => {
    renderCommitments();
    await loaded();
    // 14.8k of usage covered for 10k of commitment, 1k of it unused; 5.2k left on demand.
    expect(within(tile('Effective savings rate')).getByText('24.0%')).toBeDefined();
    expect(within(tile('Effective savings rate')).getByText('$4.8k saved on $20.0k of eligible usage')).toBeDefined();
    expect(within(tile('Net savings')).getByText('$4.8k')).toBeDefined();
    expect(within(tile('Net savings')).getByText('$5.8k off the covered usage, less $1.0k unused')).toBeDefined();
    expect(within(tile('Coverage')).getByText('74.0%')).toBeDefined();
    expect(within(tile('Utilization')).getByText('90.0%')).toBeDefined();
    expect(within(tile('Unused commitment')).getByText('$1.0k')).toBeDefined();
    expect(within(tile('Unused commitment')).getByText('Across 1 commitment')).toBeDefined();
  });

  it('breaks the figures down by commitment type', async () => {
    renderCommitments();
    await loaded();
    const table = screen.getByRole('table', { name: 'Commitments by type' });
    const plan = within(table).getByRole('row', { name: /^Savings Plan/ });
    // 6k of cost, 1k unused: 83.3% used; 9k covered: 3k saved, a third.
    expect(within(plan).getAllByRole('cell').map(c => c.textContent)).toEqual(['$6.0k', '$1.0k', '83.3%', '$9.0k', '$3.0k', '33.3%']);
    const reservation = within(table).getByRole('row', { name: /^Reservation/ });
    expect(within(reservation).getAllByRole('cell').map(c => c.textContent)).toEqual(['$4.0k', '$0.00', '100.0%', '$5.8k', '$1.8k', '31.0%']);
  });

  it('splits coverage by service, then by the dimension picked', async () => {
    const { user } = renderCommitments();
    await loaded();
    const section = screen.getByRole('region', { name: 'Coverage by service' });
    await waitFor(() => { expect(within(section).getByText('Amazon Elastic Compute Cloud')).toBeDefined(); });
    const ec2 = within(section).getByRole('row', { name: /Amazon Elastic Compute Cloud/ });
    // 9k covered of 12k eligible, bought for 5k.
    expect(within(ec2).getAllByRole('cell').map(c => c.textContent)).toEqual(['Amazon Elastic Compute Cloud', '$12.0k', '$9.0k', '$3.0k', '75.0%', '$4.0k']);
    // Usage with no value for the dimension is a group of its own, never covered here.
    const none = within(section).getByRole('row', { name: /\(none\)/ });
    expect(within(none).getAllByRole('cell').map(c => c.textContent)).toEqual(['(none)', '$200.00', '$0.00', '$200.00', '0.0%', '$0.00']);

    await user.click(within(section).getByRole('button', { name: 'Team' }));
    const byTeam = await screen.findByRole('region', { name: 'Coverage by team' });
    await waitFor(() => { expect(within(byTeam).getByText('tag_team-a')).toBeDefined(); });
    // A resource is its own group and the provider is the scope: neither is offered.
    expect(within(byTeam).queryByRole('button', { name: 'Resource' })).toBeNull();
    expect(within(byTeam).queryByRole('button', { name: 'Provider' })).toBeNull();
  });

  it('lists each commitment by its own name, and its lines when opened', async () => {
    const { user } = renderCommitments();
    await loaded();
    const section = screen.getByRole('region', { name: '2 commitments' });
    const plan = within(section).getByRole('row', { name: /sp-compute-1/ });
    expect(within(plan).getByText('3 year No Upfront Compute Savings Plan')).toBeDefined();
    expect(within(plan).getByText('83.3%')).toBeDefined();
    expect(within(section).queryByText(MOCK_SAVINGS_PLAN.id)).toBeNull();
    // The cell's value (its tooltip, and what a CSV export writes) is the
    // whole id; only its text is shortened.
    expect(within(plan).getByTitle(MOCK_SAVINGS_PLAN.id).textContent).toBe('sp-compute-1');
    await user.click(within(plan).getByRole('button', { name: 'Row details' }));
    expect(within(section).getByText(MOCK_SAVINGS_PLAN.id)).toBeDefined();
    expect(within(section).getByText('ComputeSP:3yrNoUpfront')).toBeDefined();
  });

  it('keeps only the commitments with unused cost when asked', async () => {
    const { user } = renderCommitments();
    await loaded();
    const section = screen.getByRole('region', { name: '2 commitments' });
    expect(within(section).getByRole('row', { name: /ri-mysql-1/ })).toBeDefined();
    await user.click(within(section).getByRole('checkbox', { name: 'Only those with unused cost' }));
    expect(within(section).queryByRole('row', { name: /ri-mysql-1/ })).toBeNull();
    expect(within(section).getByRole('row', { name: /sp-compute-1/ })).toBeDefined();
  });

  it('closes an opened commitment when the filter changes the rows under it', async () => {
    // The reservation first: filtered out, the plan takes its place.
    const { user } = renderCommitments(withOverview(base => ({ ...base, commitments: [MOCK_RESERVATION, MOCK_SAVINGS_PLAN] })));
    await loaded();
    const section = screen.getByRole('region', { name: '2 commitments' });
    await user.click(within(within(section).getByRole('row', { name: /ri-mysql-1/ })).getByRole('button', { name: 'Row details' }));
    expect(within(section).getByText(MOCK_RESERVATION.id)).toBeDefined();

    await user.click(within(section).getByRole('checkbox', { name: 'Only those with unused cost' }));
    expect(within(section).getByRole('row', { name: /sp-compute-1/ })).toBeDefined();
    expect(within(section).queryByText(MOCK_SAVINGS_PLAN.id)).toBeNull();
  });

  describe('ended commitments', () => {
    const withEnded = () => withOverview(base => ({
      ...base,
      commitments: [MOCK_ENDED_RESERVATION, ...base.commitments],
      commitmentCount: 3,
    }));

    it('shows the day a commitment ended, and how much of the unused cost listed is on ended ones', async () => {
      renderCommitments(withEnded());
      await loaded();
      const section = screen.getByRole('region', { name: '3 commitments' });
      expect(within(within(section).getByRole('row', { name: /ri-old-1/ })).getByText('Mar 10, 2026')).toBeDefined();
      expect(within(section).getByText(/1 of them ended in the period, with \$700\.00 of the \$1\.7k unused cost listed\./)).toBeDefined();
      // A commitment still billed has no end to show.
      expect(within(section).getByRole('row', { name: /ri-mysql-1/ }).textContent).not.toMatch(/, 20\d\d/);
    });

    it('says nothing of ended commitments when none of those listed has ended', async () => {
      renderCommitments();
      await loaded();
      expect(within(screen.getByRole('region', { name: '2 commitments' })).queryByText(/ended in the period/)).toBeNull();
    });

    it('gives the term and the fee\'s first and last minute when a commitment is opened', async () => {
      const { user } = renderCommitments(withEnded());
      await loaded();
      const section = screen.getByRole('region', { name: '3 commitments' });
      await user.click(within(within(section).getByRole('row', { name: /ri-old-1/ })).getByRole('button', { name: 'Row details' }));
      expect(within(section).getByText('3-year, no upfront, Convertible')).toBeDefined();
      expect(within(section).getByText('2026-03-02 08:30 UTC')).toBeDefined();
      expect(within(section).getByText('2026-03-10 12:16 UTC')).toBeDefined();
    });

    it('hides the ended commitments when asked, with or without the unused filter', async () => {
      const { user } = renderCommitments(withEnded());
      await loaded();
      const section = screen.getByRole('region', { name: '3 commitments' });
      await user.click(within(section).getByRole('checkbox', { name: 'Hide ended' }));
      expect(within(section).queryByRole('row', { name: /ri-old-1/ })).toBeNull();
      expect(within(section).getByRole('row', { name: /ri-mysql-1/ })).toBeDefined();
      await user.click(within(section).getByRole('checkbox', { name: 'Only those with unused cost' }));
      expect(within(section).queryByRole('row', { name: /ri-mysql-1/ })).toBeNull();
      expect(within(section).getByRole('row', { name: /sp-compute-1/ })).toBeDefined();
    });

    it('keeps a commitment whose fee stops after the period shown', async () => {
      // The range ends before today; this fee stops the day after it.
      const api = new MockCostApi();
      vi.spyOn(api, 'queryCommitments').mockImplementation((params) => {
        const next = new Date(`${params.dateRange.end}T00:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        const base = mockCommitmentsResult(params.dateRange);
        return Promise.resolve({ ...base, commitments: [{ ...MOCK_ENDED_RESERVATION, endsAt: `${next.toISOString().slice(0, 10)} 09:00` }, ...base.commitments], commitmentCount: 3 });
      });
      const { user } = renderCommitments(api);
      await loaded();
      const section = screen.getByRole('region', { name: '3 commitments' });
      expect(within(section).queryByText(/ended in the period/)).toBeNull();
      await user.click(within(section).getByRole('checkbox', { name: 'Hide ended' }));
      expect(within(section).getByRole('row', { name: /ri-old-1/ })).toBeDefined();
    });
  });

  it('does not call a commitment unused over a fraction of a cent', async () => {
    const { user } = renderCommitments(withOverview(base => ({
      ...base,
      commitments: [MOCK_SAVINGS_PLAN, { ...MOCK_RESERVATION, unusedCost: asDollars(0.0004) }],
    })));
    await loaded();
    expect(within(tile('Unused commitment')).getByText('Across 1 commitment')).toBeDefined();
    const section = screen.getByRole('region', { name: '2 commitments' });
    await user.click(within(section).getByRole('checkbox', { name: 'Only those with unused cost' }));
    expect(within(section).queryByRole('row', { name: /ri-mysql-1/ })).toBeNull();
    expect(within(section).getByRole('row', { name: /sp-compute-1/ })).toBeDefined();
  });

  it('marks unused cost in red only where it is half a cent or more', async () => {
    renderCommitments();
    await loaded();
    expect(within(tile('Unused commitment')).getByText('$1.0k').className).toContain('text-negative');
    const byType = screen.getByRole('table', { name: 'Commitments by type' });
    expect(within(within(byType).getByRole('row', { name: /^Savings Plan/ })).getByText('$1.0k').className).toContain('text-negative');
    cleanup();

    renderCommitments(withOverview(base => ({
      ...base,
      totals: { ...base.totals, unusedCost: asDollars(0.0004) },
      byType: base.byType.map(t => ({ ...t, unusedCost: asDollars(t.unusedCost > 0 ? 0.0004 : 0) })),
      commitments: [MOCK_RESERVATION],
      commitmentCount: 1,
    })));
    await loaded();
    // A value shown as $0.00 next to "used in full" is no alarm.
    expect(within(tile('Unused commitment')).getByText('Every commitment was used in full')).toBeDefined();
    expect(within(tile('Unused commitment')).getByText('$0.00').className).not.toContain('text-negative');
    const plan = within(screen.getByRole('table', { name: 'Commitments by type' })).getByRole('row', { name: /^Savings Plan/ });
    expect(within(plan).getByText('$0.00').className).not.toContain('text-negative');
  });

  // The bars sit side by side with only the ends of the axis labelled: a day
  // left out would close the gap it should leave.
  it('gives every day of the range a bar, an empty one where nothing was read', async () => {
    renderCommitments();
    await loaded();
    // The mock answers two days of March, for the range Feb 16 to Mar 18.
    for (const title of ['Eligible usage, at on-demand cost', 'Commitment cost']) {
      const chart = screen.getByRole('region', { name: title });
      expect(within(chart).getByText('Feb 16')).toBeDefined();
      expect(within(chart).getByText('Mar 18')).toBeDefined();
    }
  });

  it('gives every week of the range a bar in Weekly, the newest one included', async () => {
    const { user } = renderCommitments(withOverview(base => ({ ...base, series: base.series.slice(0, 1).map(p => ({ ...p, date: asDateString('2026-03-02') })) })));
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Weekly' }));
    // Feb 16 to Mar 22: weeks 8 to 12, the mock answering week 10 alone.
    await waitFor(() => {
      const chart = screen.getByRole('region', { name: 'Commitment cost' });
      expect(within(chart).getByText('W8 2026')).toBeDefined();
      expect(within(chart).getByText('W12 2026')).toBeDefined();
    });
  });

  it('says so when the list is the head of a longer one', async () => {
    renderCommitments(withOverview(base => ({
      ...base,
      commitments: [MOCK_SAVINGS_PLAN, { ...MOCK_RESERVATION, unusedCost: asDollars(40) }],
      commitmentCount: 5000,
    })));
    await loaded();
    const section = screen.getByRole('region', { name: '5,000 commitments' });
    expect(within(section).getByText(/^The 2 with the most unused cost\./)).toBeDefined();
    // Both listed rows have an unused part, so rows past the cap may too.
    expect(within(tile('Unused commitment')).getByText('Across 2+ commitments')).toBeDefined();
  });

  it('does not call every commitment used when the unused cost names none', async () => {
    const { user } = renderCommitments(withOverview(base => ({ ...base, commitments: [], commitmentCount: 0 })));
    await loaded();
    expect(within(tile('Unused commitment')).getByText('On lines that name no commitment')).toBeDefined();
    // Nor does the empty list say none was left unused.
    const section = screen.getByRole('region', { name: '0 commitments' });
    expect(within(section).getByText('No line in this period names its commitment.')).toBeDefined();
    expect(within(section).queryByText('No commitment was left unused.')).toBeNull();
    // A filter has nothing to leave out: it is not why the list is empty.
    await user.click(within(section).getByRole('checkbox', { name: 'Hide ended' }));
    expect(within(section).getByText('No line in this period names its commitment.')).toBeDefined();
    expect(within(section).queryByText('Every commitment listed has ended.')).toBeNull();
    await user.click(within(section).getByRole('checkbox', { name: 'Only those with unused cost' }));
    expect(within(section).getByText('No line in this period names its commitment.')).toBeDefined();
  });

  it('says so when the coverage split is the head of a longer one', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'queryCommitmentCoverage').mockImplementation(params => Promise.resolve({
      ...mockCommitmentCoverageResult(params.dateRange, params.groupBy),
      entityCount: 1200,
    }));
    renderCommitments(api);
    await loaded();
    const section = screen.getByRole('region', { name: 'Coverage by service' });
    await waitFor(() => { expect(within(section).getByText(/The 3 with the most eligible usage, of 1,200\./)).toBeDefined(); });
  });

  it('has no rate to show where nothing was committed or eligible', async () => {
    renderCommitments(withOverview(base => ({
      ...base,
      totals: { usedCost: asDollars(0), unusedCost: asDollars(300), coveredOnDemandCost: asDollars(0), uncoveredOnDemandCost: asDollars(0) },
    })));
    await loaded();
    expect(within(tile('Effective savings rate')).getByText('—')).toBeDefined();
    expect(within(tile('Coverage')).getByText('—')).toBeDefined();
    expect(within(tile('Utilization')).getByText('0.0%')).toBeDefined();
    expect(within(tile('Net savings')).getByText('$-300.00')).toBeDefined();
  });

  it('explains an empty period instead of showing zeros', async () => {
    renderCommitments(withOverview(base => ({
      ...base,
      totals: { usedCost: asDollars(0), unusedCost: asDollars(0), coveredOnDemandCost: asDollars(0), uncoveredOnDemandCost: asDollars(0) },
      byType: [], series: [], commitments: [], commitmentCount: 0,
    })));
    await waitFor(() => { expect(screen.getByText('No commitments in this period')).toBeDefined(); });
    expect(screen.queryByRole('group', { name: 'Effective savings rate' })).toBeNull();
  });

  // The hourly files hold fewer days and providers than the daily ones:
  // nothing in them is not "no commitments".
  it('says the hourly files hold nothing, not that the period has no commitment', async () => {
    const api = new HourlyApi();
    vi.spyOn(api, 'queryCommitments').mockImplementation(params => Promise.resolve(params.granularity === 'hourly'
      ? { dateRange: params.dateRange, totals: EMPTY_COMMITMENT_TOTALS, byType: [], series: [], commitments: [], commitmentCount: 0 }
      : mockCommitmentsResult(params.dateRange)));
    const { user } = renderCommitments(api);
    await loaded();
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Hourly' })).toHaveProperty('disabled', false); });
    await user.click(screen.getByRole('button', { name: 'Hourly' }));
    expect(await screen.findByText('No commitments by the hour in this period')).toBeDefined();
    expect(screen.getByText(/Daily reads every day synced\./)).toBeDefined();
    expect(screen.queryByText('No commitments in this period')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Daily' }));
    await loaded();
    expect(screen.queryByText('No commitments by the hour in this period')).toBeNull();
  });

  it('shows why the figures could not be read', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'queryCommitments').mockRejectedValue(new Error("Error invoking remote method 'query:commitments': Error: cost-scope.yaml does not load"));
    renderCommitments(api);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('cost-scope.yaml does not load');
  });

  describe('usage filters', () => {
    const RDS = 'Amazon Relational Database Service';
    const dateRange = { start: '2026-02-16', end: '2026-03-18' };

    function usageChart(): HTMLElement {
      return screen.getByRole('region', { name: 'Eligible usage, at on-demand cost' });
    }

    function filterRow(): HTMLElement {
      return screen.getByRole('group', { name: 'Filter usage' });
    }

    /** The coverage split, once its rows are in. */
    async function coverageSection(): Promise<HTMLElement> {
      // Found, not read: a new granularity puts the page back to loading first.
      const section = await screen.findByRole('region', { name: 'Coverage by service' });
      await waitFor(() => { expect(within(section).getByText('Amazon Elastic Compute Cloud')).toBeDefined(); });
      return section;
    }

    it('reads no filtered series while nothing is filtered', async () => {
      const api = new MockCostApi();
      const usage = vi.spyOn(api, 'queryCommitmentUsage');
      renderCommitments(api);
      await loaded();
      await coverageSection();
      expect(usage).not.toHaveBeenCalled();
      // The tallest bar: 7.4k covered and 2.6k on demand.
      expect(within(usageChart()).getByText('$10.0k')).toBeDefined();
      expect(screen.queryByText(/show the usage these filters keep/)).toBeNull();
    });

    it('filters the usage chart and the coverage split to a name clicked in the split', async () => {
      const api = new MockCostApi();
      const usage = vi.spyOn(api, 'queryCommitmentUsage');
      const coverage = vi.spyOn(api, 'queryCommitmentCoverage');
      const cancel = vi.spyOn(api, 'cancelPendingQueries');
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));

      const filters = { service: [RDS] };
      await waitFor(() => {
        expect(usage).toHaveBeenCalledWith({ dateRange, granularity: 'daily', filters, origin: 'commitments:usage' });
        expect(coverage).toHaveBeenLastCalledWith({ dateRange, groupBy: 'service', filters, origin: 'commitments:coverage:service' });
      });
      // The filtered series: 2.9k covered and 1k on demand a day, on the same days.
      await waitFor(() => { expect(within(usageChart()).getByText('$3.9k')).toBeDefined(); });
      expect(within(usageChart()).getByText('Feb 16')).toBeDefined();
      expect(within(usageChart()).getByText('Mar 18')).toBeDefined();
      // Every type of the period keeps its place in the legend.
      expect(within(usageChart()).getByText('Covered: Savings Plan')).toBeDefined();
      expect(within(filterRow()).getByRole('button', { name: `Service: ${RDS}` })).toBeDefined();
      expect(screen.getByText(/\$7\.8k of eligible usage matches, 74\.4% of it covered\./)).toBeDefined();
      await waitFor(() => { expect(within(section).queryByText('Amazon Elastic Compute Cloud')).toBeNull(); });
      expect(within(section).getByRole('row', { name: new RegExp(RDS) })).toBeDefined();

      // Unused commitment is no usage: the figures of whole commitments stay.
      expect(within(tile('Coverage')).getByText('74.0%')).toBeDefined();
      expect(within(tile('Unused commitment')).getByText('$1.0k')).toBeDefined();
      expect(within(screen.getByRole('region', { name: 'Commitment cost' })).getByText('$5.2k')).toBeDefined();
      expect(screen.getByRole('region', { name: '2 commitments' })).toBeDefined();
      // The queries of the filters before are stopped: once, for the one change.
      expect(cancel).toHaveBeenCalledOnce();

      await user.click(within(filterRow()).getByRole('button', { name: 'Clear Service filter' }));
      await waitFor(() => { expect(within(usageChart()).getByText('$10.0k')).toBeDefined(); });
      expect(usage).toHaveBeenCalledOnce();
      expect(coverage).toHaveBeenLastCalledWith({ dateRange, groupBy: 'service', origin: 'commitments:coverage:service' });
      expect(screen.queryByText(/show the usage these filters keep/)).toBeNull();
      expect(cancel).toHaveBeenCalledTimes(2);
    });

    it('adds each name clicked, the group with no value included, and none twice', async () => {
      const api = new MockCostApi();
      // A split that stays whole under a filter, to click a second name in.
      vi.spyOn(api, 'queryCommitmentCoverage').mockImplementation(params => Promise.resolve(mockCommitmentCoverageResult(params.dateRange, params.groupBy)));
      const usage = vi.spyOn(api, 'queryCommitmentUsage');
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));
      await user.click(await within(section).findByRole('button', { name: '(none)' }));
      await waitFor(() => {
        expect(usage).toHaveBeenLastCalledWith({ dateRange, granularity: 'daily', filters: { service: [RDS, ''] }, origin: 'commitments:usage' });
      });
      expect(within(filterRow()).getByRole('button', { name: 'Service · 2' })).toBeDefined();
      await user.click(await within(section).findByRole('button', { name: RDS }));
      await waitFor(() => { expect(within(usageChart()).getByText('$3.9k')).toBeDefined(); });
      expect(usage).toHaveBeenCalledTimes(2);
    });

    // The picker lists a re-ticked value last: the same values in another
    // order are the same filter, and nothing is read for it.
    it('reads nothing again when the same values are applied in another order', async () => {
      const api = new MockCostApi();
      const usage = vi.spyOn(api, 'queryCommitmentUsage');
      const { user } = renderCommitments(api);
      await loaded();
      await coverageSection();
      await user.click(within(filterRow()).getByRole('button', { name: 'Service' }));
      await within(filterRow()).findByRole('checkbox', { name: RDS });
      await user.click(within(filterRow()).getByRole('button', { name: 'Apply' }));
      await waitFor(() => { expect(within(usageChart()).getByText('$3.9k')).toBeDefined(); });
      expect(usage).toHaveBeenCalledOnce();

      await user.click(within(filterRow()).getByRole('button', { name: 'Service · 3' }));
      const first = await within(filterRow()).findByRole('checkbox', { name: 'Amazon Elastic Compute Cloud' });
      await user.click(first);
      await user.click(first);
      await user.click(within(filterRow()).getByRole('button', { name: 'Apply' }));
      await waitFor(() => { expect(within(filterRow()).queryByRole('button', { name: 'Apply' })).toBeNull(); });
      expect(within(filterRow()).getByRole('button', { name: 'Service · 3' })).toBeDefined();
      expect(usage).toHaveBeenCalledOnce();
    });

    // Accounts are shown by name and filtered by id: a blank name is an
    // unnamed account, and '' would filter on usage with no account at all.
    it('offers no filter on an account with a blank name', async () => {
      const { user } = renderCommitments();
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: 'Account' }));
      const byAccount = await screen.findByRole('region', { name: 'Coverage by account' });
      await waitFor(() => { expect(within(byAccount).getByRole('button', { name: 'account-a' })).toBeDefined(); });
      expect(within(byAccount).getByRole('row', { name: /\(none\)/ })).toBeDefined();
      expect(within(byAccount).queryByRole('button', { name: '(none)' })).toBeNull();
      await user.click(within(filterRow()).getByRole('button', { name: 'Account' }));
      expect(await within(filterRow()).findByRole('checkbox', { name: 'account-a' })).toBeDefined();
      expect(within(filterRow()).queryByRole('checkbox', { name: '(none)' })).toBeNull();
    });

    it('offers a dimension\'s values with their eligible usage, read under the other filters', async () => {
      const api = new MockCostApi();
      const coverage = vi.spyOn(api, 'queryCommitmentCoverage');
      const usage = vi.spyOn(api, 'queryCommitmentUsage');
      const { user } = renderCommitments(api);
      await loaded();
      await coverageSection();
      await user.click(within(filterRow()).getByRole('button', { name: 'Team' }));
      await waitFor(() => {
        expect(coverage).toHaveBeenLastCalledWith({ dateRange, groupBy: 'tag_team', origin: 'commitments:filter:tag_team' });
      });
      // A value is listed with its eligible usage: 9k covered and 3k on demand.
      const value = await within(filterRow()).findByRole('checkbox', { name: 'tag_team-a' });
      expect(within(filterRow()).getByText('$12.0k')).toBeDefined();
      await user.click(within(filterRow()).getByRole('checkbox', { name: 'tag_team-b' }));
      await user.click(within(filterRow()).getByRole('checkbox', { name: '(none)' }));
      expect(value).toHaveProperty('checked', true);
      await user.click(within(filterRow()).getByRole('button', { name: 'Apply' }));
      const filters = { tag_team: ['tag_team-a'] };
      await waitFor(() => {
        expect(usage).toHaveBeenLastCalledWith({ dateRange, granularity: 'daily', filters, origin: 'commitments:usage' });
        expect(coverage).toHaveBeenLastCalledWith({ dateRange, groupBy: 'service', filters, origin: 'commitments:coverage:service' });
      });
      // The next dimension's values are read under the filter just set.
      await user.click(within(filterRow()).getByRole('button', { name: 'Service' }));
      await waitFor(() => {
        expect(coverage).toHaveBeenLastCalledWith({ dateRange, groupBy: 'service', filters, origin: 'commitments:filter:service' });
      });
      // A resource is its own group and the provider is the scope, as in the split.
      expect(within(filterRow()).queryByRole('button', { name: 'Resource' })).toBeNull();
      expect(within(filterRow()).queryByRole('button', { name: 'Provider' })).toBeNull();
    });

    it('reads the filtered series by the hour in Hourly, on the hours the charts share', async () => {
      const api = new HourlyApi();
      const usage = vi.spyOn(api, 'queryCommitmentUsage').mockImplementation(params => {
        // The first of the two hours alone has usage the filter keeps.
        const whole = mockCommitmentUsageResult(params.dateRange, params.granularity, params.filters);
        return Promise.resolve({ ...whole, series: whole.series.slice(0, 1) });
      });
      const { user } = renderCommitments(api);
      await loaded();
      await waitFor(() => { expect(screen.getByRole('button', { name: 'Hourly' })).toHaveProperty('disabled', false); });
      await user.click(screen.getByRole('button', { name: 'Hourly' }));
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));
      await waitFor(() => {
        expect(usage).toHaveBeenLastCalledWith({ dateRange, granularity: 'hourly', filters: { service: [RDS] }, origin: 'commitments:usage' });
      });
      await waitFor(() => { expect(within(usageChart()).getByText('$3.9k')).toBeDefined(); });
      // The hour with nothing left keeps its bar, so both charts stay hour for hour.
      expect(within(usageChart()).getByText('Mar 1 00:00')).toBeDefined();
      expect(within(usageChart()).getByText('Mar 1 01:00')).toBeDefined();
    });

    it('shows the chart loading, then why the filtered series could not be read', async () => {
      const api = new MockCostApi();
      let fail: (reason: Error) => void = () => undefined;
      vi.spyOn(api, 'queryCommitmentUsage').mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));
      await waitFor(() => { expect(usageChart().getAttribute('aria-busy')).toBe('true'); });
      // The unfiltered bars are not left standing in for the filtered ones.
      expect(within(usageChart()).queryByText('$10.0k')).toBeNull();
      fail(new Error("Error invoking remote method 'query:commitment-usage': Error: Unknown dimension \"service\""));
      const alert = await within(usageChart()).findByRole('alert');
      expect(alert.textContent).toContain('Unknown dimension');
      expect(screen.getByRole('region', { name: 'Commitment cost' })).toBeDefined();
    });

    it('says no eligible usage matches when the filters leave the split empty', async () => {
      const api = new MockCostApi();
      vi.spyOn(api, 'queryCommitmentCoverage').mockImplementation(params => Promise.resolve(params.filters === undefined
        ? mockCommitmentCoverageResult(params.dateRange, params.groupBy)
        : { dateRange: params.dateRange, rows: [], entityCount: 0 }));
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));
      expect(await within(section).findByText('No eligible usage matches these filters.')).toBeDefined();
    });
  });

  it('says Google Cloud commitments are not counted when the workspace has a GCP provider', async () => {
    const api = new MockCostApi();
    vi.spyOn(api, 'getConfig').mockResolvedValue(MOCK_MIXED_PROVIDER_CONFIG);
    renderCommitments(api);
    await loaded();
    expect(await screen.findByText(/Google Cloud reports committed use discounts as credits/)).toBeDefined();
    cleanup();
    renderCommitments();
    await loaded();
    expect(screen.queryByText(/Google Cloud reports committed use discounts/)).toBeNull();
  });
});
