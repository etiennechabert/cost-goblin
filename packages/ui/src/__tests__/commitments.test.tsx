import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_COMMITMENT_TOTALS, NO_SPOT_USAGE, asDateString, asDollars } from '@costgoblin/core/browser';
import type { CommitmentsResult } from '@costgoblin/core/browser';
import { CostApiProvider } from '../hooks/use-cost-api.js';
import { PaletteProvider } from '../hooks/use-palette.js';
import { MOCK_MIXED_PROVIDER_CONFIG, MockCostApi } from '../__fixtures__/mock-api.js';
import { MOCK_ENDED_RESERVATION, MOCK_RESERVATION, MOCK_SAVINGS_PLAN, mockCommitmentCoverageResult, mockCommitmentsResult } from '../__fixtures__/commitments.js';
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

/** The usage chart's title when the range has spot usage, as the mock's has. */
const USAGE_CHART = 'Eligible usage and spot, at on-demand cost';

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

const NO_ENDED_UNUSED = { cost: asDollars(0), count: 0, ofCost: asDollars(0) };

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
    expect(within(ec2).getAllByRole('cell').map(c => c.textContent)).toEqual(['Amazon Elastic Compute Cloud', '$12.0k', '$9.0k', '$3.0k', '75.0%', '$4.0k', '$1.2k']);
    // Usage with no value for the dimension is a group of its own, never covered here.
    const none = within(section).getByRole('row', { name: /\(none\)/ });
    expect(within(none).getAllByRole('cell').map(c => c.textContent)).toEqual(['(none)', '$200.00', '$0.00', '$200.00', '0.0%', '$0.00', '$0.00']);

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
      totals: { ...base.totals, unusedCost: asDollars(base.totals.unusedCost + 700) },
      endedUnused: { cost: asDollars(700), count: 1, ofCost: asDollars(base.totals.unusedCost + 700) },
    }));

    it('leaves the ended commitments out of the list until asked, saying how much unused cost is on them', async () => {
      const { user } = renderCommitments(withEnded());
      await loaded();
      const section = screen.getByRole('region', { name: '3 commitments' });
      expect(within(section).queryByRole('row', { name: /ri-old-1/ })).toBeNull();
      expect(within(section).getByText(/1 that ended in the period is hidden, with \$700\.00 of the \$1\.7k unused cost listed\./)).toBeDefined();
      // Its cost is still in the period's figures, and the tile says how much of them it is.
      expect(within(tile('Unused commitment')).getByText('$1.7k')).toBeDefined();
      expect(within(tile('Unused commitment')).getByText('$1.0k on commitments still running, $700.00 on 1 that ended')).toBeDefined();
      await user.click(within(section).getByRole('checkbox', { name: 'Show ended' }));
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
      await user.click(within(section).getByRole('checkbox', { name: 'Show ended' }));
      await user.click(within(within(section).getByRole('row', { name: /ri-old-1/ })).getByRole('button', { name: 'Row details' }));
      expect(within(section).getByText('3-year, no upfront, Convertible')).toBeDefined();
      expect(within(section).getByText('2026-03-02 08:30 UTC')).toBeDefined();
      expect(within(section).getByText('2026-03-10 12:16 UTC')).toBeDefined();
    });

    // By the hour the total is of the hourly files, which can hold fewer
    // days than the daily ones the ended part is read from.
    it('splits the unused cost by the hour only when the daily files give the same total', async () => {
      const api = new HourlyApi();
      const ended = { cost: asDollars(700), count: 1 };
      const answer = vi.spyOn(api, 'queryCommitments');
      answer.mockImplementation(params => Promise.resolve({
        ...mockCommitmentsResult(params.dateRange, params.granularity),
        // 1k unused in the hours read; the daily files hold 1.7k.
        endedUnused: { ...ended, ofCost: asDollars(params.granularity === 'hourly' ? 1700 : 1000) },
      }));
      const { user } = renderCommitments(api);
      await loaded();
      expect(within(tile('Unused commitment')).getByText('$300.00 on commitments still running, $700.00 on 1 that ended')).toBeDefined();
      await waitFor(() => { expect(screen.getByRole('button', { name: 'Hourly' })).toHaveProperty('disabled', false); });
      await user.click(screen.getByRole('button', { name: 'Hourly' }));
      await waitFor(() => { expect(within(tile('Unused commitment')).getByText('Across 1 commitment, 1 of them ended')).toBeDefined(); });
      answer.mockImplementation(params => Promise.resolve({
        ...mockCommitmentsResult(params.dateRange, params.granularity),
        endedUnused: { ...ended, ofCost: asDollars(1000) },
      }));
      await user.click(screen.getByRole('button', { name: 'Daily' }));
      await user.click(screen.getByRole('button', { name: 'Hourly' }));
      await waitFor(() => { expect(within(tile('Unused commitment')).getByText('$300.00 on commitments still running, $700.00 on 1 that ended')).toBeDefined(); });
    });

    it('keeps the ended commitments out with the unused filter on, and shows them with it when asked', async () => {
      const { user } = renderCommitments(withEnded());
      await loaded();
      const section = screen.getByRole('region', { name: '3 commitments' });
      expect(within(section).getByRole('row', { name: /ri-mysql-1/ })).toBeDefined();
      await user.click(within(section).getByRole('checkbox', { name: 'Only those with unused cost' }));
      expect(within(section).queryByRole('row', { name: /ri-mysql-1/ })).toBeNull();
      expect(within(section).queryByRole('row', { name: /ri-old-1/ })).toBeNull();
      expect(within(section).getByRole('row', { name: /sp-compute-1/ })).toBeDefined();
      await user.click(within(section).getByRole('checkbox', { name: 'Show ended' }));
      expect(within(section).getByRole('row', { name: /ri-old-1/ })).toBeDefined();
    });

    it('says every commitment listed has ended, and how to see them', async () => {
      renderCommitments(withOverview(base => ({ ...base, commitments: [MOCK_ENDED_RESERVATION], commitmentCount: 1 })));
      await loaded();
      const section = screen.getByRole('region', { name: '1 commitment' });
      expect(within(section).getByText('Every commitment listed has ended. Tick "Show ended" to see them.')).toBeDefined();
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
      renderCommitments(api);
      await loaded();
      const section = screen.getByRole('region', { name: '3 commitments' });
      expect(within(section).queryByText(/ended in the period/)).toBeNull();
      // Listed without "Show ended": it has not ended in the period shown.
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

  // Spot usage is no commitment's and no gap in coverage: it is shown beside
  // the figures, and only where there is some.
  describe('spot usage', () => {
    const withoutSpot = (base: CommitmentsResult): CommitmentsResult => ({ ...base, spot: NO_SPOT_USAGE, series: base.series.map(p => ({ ...p, spot: NO_SPOT_USAGE })) });

    it('gives what spot usage cost in a tile, a series at list price and a column of the split', async () => {
      renderCommitments();
      await loaded();
      expect(within(tile('Spot usage')).getByText('$1.2k')).toBeDefined();
      expect(within(tile('Spot usage')).getByText(/^60\.0% under its on-demand price of \$3\.0k\. No commitment can cover it/)).toBeDefined();
      // The other figures are those of the usage a commitment can cover.
      expect(within(tile('Coverage')).getByText('74.0%')).toBeDefined();
      const chart = screen.getByRole('region', { name: USAGE_CHART });
      expect(within(chart).getByText('Spot, at list price')).toBeDefined();
      // 7.4k covered, 2.6k on demand and 1.5k of spot at list price a day.
      expect(within(chart).getAllByText('$11.5k').length).toBeGreaterThan(0);
      const section = screen.getByRole('region', { name: 'Coverage by service' });
      expect(await within(section).findByRole('columnheader', { name: /Spot cost/ })).toBeDefined();
      expect(within(section).getByText(/Spot cost is what the spot usage there was billed/)).toBeDefined();
    });

    it('shows no tile, series or column for usage with no spot', async () => {
      const api = withOverview(withoutSpot);
      vi.spyOn(api, 'queryCommitmentCoverage').mockImplementation((params) => {
        const base = mockCommitmentCoverageResult(params.dateRange, params.groupBy, params.filters, params.plan);
        return Promise.resolve({ ...base, rows: base.rows.map(row => ({ ...row, spotCost: asDollars(0) })) });
      });
      renderCommitments(api);
      await loaded();
      expect(screen.queryByRole('group', { name: 'Spot usage' })).toBeNull();
      const chart = screen.getByRole('region', { name: 'Eligible usage, at on-demand cost' });
      expect(within(chart).queryByText('Spot, at list price')).toBeNull();
      const section = screen.getByRole('region', { name: 'Coverage by service' });
      await waitFor(() => { expect(within(section).getByText('Amazon Elastic Compute Cloud')).toBeDefined(); });
      expect(within(section).queryByRole('columnheader', { name: /Spot cost/ })).toBeNull();
    });

    // The column is there only while a row has spot usage: a sort left on it
    // would order the rows by nothing, with no header saying so.
    it('goes back to the default order when the split sorted by spot cost has no spot usage left', async () => {
      const { user } = renderCommitments();
      await loaded();
      const section = screen.getByRole('region', { name: 'Coverage by service' });
      await user.click(await within(section).findByRole('button', { name: /Spot cost/ }));
      expect(within(section).getByRole('columnheader', { name: /Spot cost/ }).textContent).toMatch(/[↑↓]/);
      // The database service has no spot usage: filtered to it, the split has none.
      await user.click(within(section).getByRole('button', { name: 'Amazon Relational Database Service' }));
      await waitFor(() => {
        expect(within(section).queryByRole('columnheader', { name: /Spot cost/ })).toBeNull();
        expect(within(section).getByRole('columnheader', { name: /Eligible usage/ }).textContent).toContain('↓');
      });
    });

    it('says nothing of a discount for spot lines that list no price above what they cost', async () => {
      renderCommitments(withOverview(base => ({ ...base, spot: { cost: asDollars(128), onDemandCost: asDollars(128) } })));
      await loaded();
      expect(within(tile('Spot usage')).getByText('No commitment can cover it, so it is in no other figure here.')).toBeDefined();
    });

    it('shows spot usage alone under a filter, and a period with no commitment without one', async () => {
      const spotOnly = (params: { dateRange: CommitmentsResult['dateRange'] }): CommitmentsResult => ({
        dateRange: params.dateRange, totals: EMPTY_COMMITMENT_TOTALS, spot: { cost: asDollars(40), onDemandCost: asDollars(100) }, byType: [],
        series: [{ date: asDateString('2026-03-01'), ...EMPTY_COMMITMENT_TOTALS, spot: { cost: asDollars(40), onDemandCost: asDollars(100) }, coveredByType: {} }],
        commitments: [], commitmentCount: 0, endedUnused: NO_ENDED_UNUSED,
      });
      const api = new MockCostApi();
      const whole = api.queryCommitments.bind(api);
      const overview = vi.spyOn(api, 'queryCommitments').mockImplementation(params => (params.filters === undefined ? whole(params) : Promise.resolve(spotOnly(params))));
      const { user, unmount } = renderCommitments(api);
      await loaded();
      const section = screen.getByRole('region', { name: 'Coverage by service' });
      await user.click(await within(section).findByRole('button', { name: 'Amazon Elastic Compute Cloud' }));
      await waitFor(() => { expect(within(tile('Spot usage')).getByText('$40.00')).toBeDefined(); });
      expect(screen.queryByText('No commitment usage matches these filters')).toBeNull();
      unmount();

      overview.mockImplementation(params => Promise.resolve(spotOnly(params)));
      renderCommitments(api);
      expect(await screen.findByText('No commitments in this period')).toBeDefined();
      expect(screen.queryByRole('group', { name: 'Spot usage' })).toBeNull();
    });
  });

  // The bars sit side by side with only the ends of the axis labelled: a day
  // left out would close the gap it should leave.
  it('gives every day of the range a bar, an empty one where nothing was read', async () => {
    renderCommitments();
    await loaded();
    // The mock answers two days of March, for the range Feb 16 to Mar 18.
    for (const title of [USAGE_CHART, 'Commitment cost']) {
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
    const { user } = renderCommitments(withOverview(base => ({ ...base, commitments: [], commitmentCount: 0, endedUnused: NO_ENDED_UNUSED })));
    await loaded();
    expect(within(tile('Unused commitment')).getByText('On lines that name no commitment')).toBeDefined();
    // Nor does the empty list say none was left unused.
    const section = screen.getByRole('region', { name: '0 commitments' });
    expect(within(section).getByText('No line in this period names its commitment.')).toBeDefined();
    expect(within(section).queryByText('No commitment was left unused.')).toBeNull();
    // A filter has nothing to leave out: it is not why the list is empty.
    expect(within(section).queryByText(/Every commitment listed has ended\./)).toBeNull();
    await user.click(within(section).getByRole('checkbox', { name: 'Show ended' }));
    expect(within(section).getByText('No line in this period names its commitment.')).toBeDefined();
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
      ? { dateRange: params.dateRange, totals: EMPTY_COMMITMENT_TOTALS, spot: NO_SPOT_USAGE, byType: [], series: [], commitments: [], commitmentCount: 0, endedUnused: NO_ENDED_UNUSED }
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
    const EC2 = 'Amazon Elastic Compute Cloud';
    const dateRange = { start: '2026-02-16', end: '2026-03-18' };
    const overviewOf = (filters?: Record<string, string[]>, granularity = 'daily') => ({ dateRange, granularity, filters, origin: 'commitments:overview' });

    function filterRow(): HTMLElement {
      return screen.getByRole('group', { name: 'Filter usage' });
    }

    /** The coverage split, once its rows are in. */
    async function coverageSection(): Promise<HTMLElement> {
      // Found, not read: a new granularity puts the page back to loading first.
      const section = await screen.findByRole('region', { name: 'Coverage by service' });
      await waitFor(() => { expect(within(section).getByText(EC2)).toBeDefined(); });
      return section;
    }

    /** The page once the filtered figures are in: the reservation's alone. */
    async function narrowed(): Promise<void> {
      await waitFor(() => { expect(within(tile('Coverage')).getByText('74.4%')).toBeDefined(); });
    }

    it('reads every figure whole while nothing is filtered', async () => {
      const api = new MockCostApi();
      const overview = vi.spyOn(api, 'queryCommitments');
      renderCommitments(api);
      await loaded();
      await coverageSection();
      expect(overview).toHaveBeenCalledExactlyOnceWith(overviewOf());
      expect(screen.queryByText(/Every figure below is of the usage these filters keep/)).toBeNull();
    });

    it('narrows every figure to a name clicked in the split', async () => {
      const api = new MockCostApi();
      const overview = vi.spyOn(api, 'queryCommitments');
      const coverage = vi.spyOn(api, 'queryCommitmentCoverage');
      const cancel = vi.spyOn(api, 'cancelPendingQueries');
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));

      const filters = { service: [RDS] };
      await waitFor(() => {
        expect(overview).toHaveBeenLastCalledWith(overviewOf(filters));
        expect(coverage).toHaveBeenLastCalledWith({ dateRange, groupBy: 'service', filters, origin: 'commitments:coverage:service' });
      });
      await narrowed();
      // The filtered figures: 4k used and 200 unused, 5.8k covered of 7.8k.
      expect(within(tile('Utilization')).getByText('95.2%')).toBeDefined();
      expect(within(tile('Unused commitment')).getByText('$200.00')).toBeDefined();
      expect(within(screen.getByRole('table', { name: 'Commitments by type' })).queryByRole('row', { name: /^Savings Plan/ })).toBeNull();
      // Both charts: 2.9k covered, 1k on demand and 500 of spot a day, 2k used and 100 unused.
      expect(within(screen.getByRole('region', { name: USAGE_CHART })).getByText('$4.4k')).toBeDefined();
      expect(within(screen.getByRole('region', { name: 'Commitment cost' })).getByText('$2.1k')).toBeDefined();
      expect(screen.getByRole('region', { name: '1 commitment' })).toBeDefined();
      expect(screen.getByText(/Those that paid for the usage the filters keep, with their whole figures\./)).toBeDefined();
      expect(within(filterRow()).getByRole('button', { name: `Service: ${RDS}` })).toBeDefined();
      expect(within(filterRow()).getByText(/Every figure below is of the usage these filters keep/)).toBeDefined();
      // The split of unused cost is an estimate, and the note says where AWS's own figures are.
      expect(within(filterRow()).getByText(/Unused cost and utilization are then estimates/)).toBeDefined();
      expect(within(filterRow()).getByRole('link', { name: 'SP Autopilot' }).getAttribute('href')).toBe('https://github.com/etiennechabert/terraform-aws-sp-autopilot');
      await waitFor(() => { expect(within(section).queryByText(EC2)).toBeNull(); });
      // The queries of the filters before are stopped: once, for the one change.
      expect(cancel).toHaveBeenCalledOnce();

      await user.click(within(filterRow()).getByRole('button', { name: 'Clear Service filter' }));
      await waitFor(() => { expect(within(tile('Coverage')).getByText('74.0%')).toBeDefined(); });
      expect(overview).toHaveBeenLastCalledWith(overviewOf());
      expect(coverage).toHaveBeenLastCalledWith({ dateRange, groupBy: 'service', origin: 'commitments:coverage:service' });
      expect(screen.getByRole('region', { name: '2 commitments' })).toBeDefined();
      expect(cancel).toHaveBeenCalledTimes(2);
    });

    // The figures read under the old filters stay, marked busy, while the new
    // ones are read: the page does not blank on every filter.
    it('keeps the figures on screen while new filters are read, then swaps them', async () => {
      const api = new MockCostApi();
      let answer: () => void = () => undefined;
      const whole = api.queryCommitments.bind(api);
      vi.spyOn(api, 'queryCommitments').mockImplementation(params => (params.filters === undefined
        ? whole(params)
        : new Promise((resolve) => { answer = () => { resolve(mockCommitmentsResult(params.dateRange, params.granularity, params.filters)); }; })));
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));
      await waitFor(() => { expect(tile('Coverage').parentElement?.parentElement?.getAttribute('aria-busy')).toBe('true'); });
      expect(within(tile('Coverage')).getByText('74.0%')).toBeDefined();
      // Dimming alone does not say "loading": a marker does.
      // By its words, not its role: the coverage table reloading is a status too.
      expect(screen.getByText('Updating the figures…').closest('output')).not.toBeNull();
      expect(within(filterRow()).getByRole('button', { name: `Service: ${RDS}` })).toBeDefined();
      answer();
      await narrowed();
      expect(screen.queryByText('Updating the figures…')).toBeNull();
      expect(tile('Coverage').parentElement?.parentElement?.getAttribute('aria-busy')).toBe('false');
    });

    it('adds each name clicked, the group with no value included, and none twice', async () => {
      const api = new MockCostApi();
      // A split that stays whole under a filter, to click a second name in.
      vi.spyOn(api, 'queryCommitmentCoverage').mockImplementation(params => Promise.resolve(mockCommitmentCoverageResult(params.dateRange, params.groupBy)));
      const overview = vi.spyOn(api, 'queryCommitments');
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));
      await user.click(await within(section).findByRole('button', { name: '(none)' }));
      await waitFor(() => { expect(overview).toHaveBeenLastCalledWith(overviewOf({ service: [RDS, ''] })); });
      expect(within(filterRow()).getByRole('button', { name: 'Service · 2' })).toBeDefined();
      await narrowed();
      await user.click(await within(section).findByRole('button', { name: RDS }));
      await narrowed();
      expect(overview).toHaveBeenCalledTimes(3);
    });

    // The picker lists a re-ticked value last: the same values in another
    // order are the same filter, and nothing is read for it.
    it('reads nothing again when the same values are applied in another order', async () => {
      const api = new MockCostApi();
      const overview = vi.spyOn(api, 'queryCommitments');
      const { user } = renderCommitments(api);
      await loaded();
      await coverageSection();
      await user.click(within(filterRow()).getByRole('button', { name: 'Service' }));
      await within(filterRow()).findByRole('checkbox', { name: RDS });
      await user.click(within(filterRow()).getByRole('button', { name: 'Apply' }));
      await narrowed();
      expect(overview).toHaveBeenCalledTimes(2);

      await user.click(within(filterRow()).getByRole('button', { name: 'Service · 3' }));
      const first = await within(filterRow()).findByRole('checkbox', { name: EC2 });
      await user.click(first);
      await user.click(first);
      await user.click(within(filterRow()).getByRole('button', { name: 'Apply' }));
      await waitFor(() => { expect(within(filterRow()).queryByRole('button', { name: 'Apply' })).toBeNull(); });
      expect(within(filterRow()).getByRole('button', { name: 'Service · 3' })).toBeDefined();
      expect(overview).toHaveBeenCalledTimes(2);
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

    it('offers a dimension\'s values with the usage a filter on them keeps, read under the other filters', async () => {
      const api = new MockCostApi();
      const coverage = vi.spyOn(api, 'queryCommitmentCoverage');
      const overview = vi.spyOn(api, 'queryCommitments');
      const { user } = renderCommitments(api);
      await loaded();
      await coverageSection();
      await user.click(within(filterRow()).getByRole('button', { name: 'Team' }));
      await waitFor(() => {
        expect(coverage).toHaveBeenLastCalledWith({ dateRange, groupBy: 'tag_team', origin: 'commitments:filter:tag_team' });
      });
      // A value is listed with its eligible usage, 9k covered and 3k on demand,
      // and what its spot usage cost: one that runs on spot alone is not at $0.
      const value = await within(filterRow()).findByRole('checkbox', { name: 'tag_team-a' });
      expect(within(filterRow()).getByText('$13.2k')).toBeDefined();
      await user.click(within(filterRow()).getByRole('checkbox', { name: 'tag_team-b' }));
      await user.click(within(filterRow()).getByRole('checkbox', { name: '(none)' }));
      expect(value).toHaveProperty('checked', true);
      await user.click(within(filterRow()).getByRole('button', { name: 'Apply' }));
      const filters = { tag_team: ['tag_team-a'] };
      await waitFor(() => {
        expect(overview).toHaveBeenLastCalledWith(overviewOf(filters));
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

    it('reads the filtered figures by the hour in Hourly', async () => {
      const api = new HourlyApi();
      const overview = vi.spyOn(api, 'queryCommitments');
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));
      await narrowed();
      await waitFor(() => { expect(screen.getByRole('button', { name: 'Hourly' })).toHaveProperty('disabled', false); });
      await user.click(screen.getByRole('button', { name: 'Hourly' }));
      await waitFor(() => { expect(overview).toHaveBeenLastCalledWith(overviewOf({ service: [RDS] }, 'hourly')); });
      await waitFor(() => {
        const chart = screen.getByRole('region', { name: 'Commitment cost' });
        expect(within(chart).getByText('Mar 1 00:00')).toBeDefined();
        expect(within(chart).getByText('$2.1k')).toBeDefined();
      });
      // The filter is still there, over the new bucket.
      expect(within(filterRow()).getByRole('button', { name: `Service: ${RDS}` })).toBeDefined();
    });

    it('shows why the filtered figures could not be read, and leaves the filter to clear', async () => {
      const api = new MockCostApi();
      const whole = api.queryCommitments.bind(api);
      vi.spyOn(api, 'queryCommitments').mockImplementation(params => (params.filters === undefined
        ? whole(params)
        : Promise.reject(new Error("Error invoking remote method 'query:commitments': Error: Unknown dimension \"service\""))));
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Unknown dimension');
      // The figures of the filters before are not left standing for these.
      expect(screen.queryByRole('group', { name: 'Coverage' })).toBeNull();
      await user.click(within(filterRow()).getByRole('button', { name: 'Clear Service filter' }));
      await loaded();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    // An answer with no figure is not kept on screen while the next one is
    // read: its "nothing here" would be said of filters not read yet.
    it('says nothing matches when the filters leave no figure, and keeps them to change', async () => {
      const api = new MockCostApi();
      const whole = api.queryCommitments.bind(api);
      let unfiltered = 0;
      let answer: () => void = () => undefined;
      vi.spyOn(api, 'queryCommitments').mockImplementation((params) => {
        if (params.filters !== undefined) {
          return Promise.resolve({ dateRange: params.dateRange, totals: EMPTY_COMMITMENT_TOTALS, spot: NO_SPOT_USAGE, byType: [], series: [], commitments: [], commitmentCount: 0, endedUnused: NO_ENDED_UNUSED });
        }
        unfiltered += 1;
        // The read after the filter is cleared is held back.
        return unfiltered === 1 ? whole(params) : new Promise((resolve) => { answer = () => { resolve(mockCommitmentsResult(params.dateRange, params.granularity)); }; });
      });
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));
      expect(await screen.findByText('No commitment usage matches these filters')).toBeDefined();
      expect(screen.queryByText('No commitments in this period')).toBeNull();
      await user.click(within(filterRow()).getByRole('button', { name: 'Clear all' }));
      await waitFor(() => { expect(unfiltered).toBe(2); });
      expect(screen.queryByText('No commitment usage matches these filters')).toBeNull();
      expect(screen.queryByText('No commitments in this period')).toBeNull();
      answer();
      await loaded();
    });

    // On-demand usage of a kind a commitment covers elsewhere is a figure to
    // show: an account can have that and nothing a commitment paid for.
    it('shows on-demand usage alone under a filter no commitment paid for', async () => {
      const api = new MockCostApi();
      const whole = api.queryCommitments.bind(api);
      vi.spyOn(api, 'queryCommitments').mockImplementation(params => (params.filters === undefined
        ? whole(params)
        : Promise.resolve({
          dateRange: params.dateRange,
          totals: { ...EMPTY_COMMITMENT_TOTALS, uncoveredOnDemandCost: asDollars(500) },
          spot: NO_SPOT_USAGE,
          byType: [],
          series: [{ date: asDateString('2026-03-01'), ...EMPTY_COMMITMENT_TOTALS, uncoveredOnDemandCost: asDollars(500), spot: NO_SPOT_USAGE, coveredByType: {} }],
          commitments: [],
          commitmentCount: 0,
          endedUnused: NO_ENDED_UNUSED,
        })));
      const { user } = renderCommitments(api);
      await loaded();
      const section = await coverageSection();
      await user.click(within(section).getByRole('button', { name: RDS }));
      await waitFor(() => { expect(within(tile('Coverage')).getByText('0.0%')).toBeDefined(); });
      expect(within(tile('Coverage')).getByText('$500.00 of eligible usage ran on demand')).toBeDefined();
      // No commitment is in these figures: none was "used in full", and the
      // empty list is the filter's doing, not lines that name no commitment.
      expect(within(tile('Unused commitment')).getByText('No commitment paid for this usage')).toBeDefined();
      const list = screen.getByRole('region', { name: '0 commitments' });
      expect(within(list).getByText('No commitment paid for the usage these filters keep.')).toBeDefined();
      expect(within(list).queryByText('No line in this period names its commitment.')).toBeNull();
    });
  });

  describe('savings plan filters', () => {
    const EC2 = 'Amazon Elastic Compute Cloud';
    const dateRange = { start: '2026-02-16', end: '2026-03-18' };

    function plans(): HTMLElement {
      return screen.getByRole('toolbar', { name: 'Covered by a savings plan:' });
    }

    it('sets the service filter to the services a kind of plan covers', async () => {
      const api = new MockCostApi();
      const overview = vi.spyOn(api, 'queryCommitments');
      const coverage = vi.spyOn(api, 'queryCommitmentCoverage');
      const { user } = renderCommitments(api);
      await loaded();
      expect(within(plans()).getAllByRole('button').map(b => b.textContent)).toEqual(['Compute', 'Database', 'SageMaker']);
      await user.click(within(plans()).getByRole('button', { name: 'Compute' }));
      await waitFor(() => {
        expect(coverage).toHaveBeenCalledWith({ dateRange, groupBy: 'service', plan: 'compute', origin: 'commitments:plan:compute' });
        expect(overview).toHaveBeenLastCalledWith({ dateRange, granularity: 'daily', filters: { service: [EC2] }, origin: 'commitments:overview' });
      });
      const row = screen.getByRole('group', { name: 'Filter usage' });
      expect(within(row).getByRole('button', { name: `Service: ${EC2}` })).toBeDefined();
      expect(within(plans()).getByRole('button', { name: 'Compute' }).getAttribute('aria-pressed')).toBe('true');
      expect(within(plans()).getByRole('button', { name: 'Database' }).getAttribute('aria-pressed')).toBe('false');

      // Another plan replaces the services; a filter on another dimension would stay.
      await user.click(within(plans()).getByRole('button', { name: 'Database' }));
      await waitFor(() => {
        expect(overview).toHaveBeenLastCalledWith({ dateRange, granularity: 'daily', filters: { service: ['Amazon Relational Database Service'] }, origin: 'commitments:overview' });
      });
      expect(within(plans()).getByRole('button', { name: 'Database' }).getAttribute('aria-pressed')).toBe('true');
      // Once the service filter is no longer what the plan set, no plan is on.
      await user.click(within(row).getByRole('button', { name: 'Clear Service filter' }));
      await waitFor(() => { expect(within(plans()).getByRole('button', { name: 'Database' }).getAttribute('aria-pressed')).toBe('false'); });
    });

    it('marks the plan being worked out as busy until its services are in', async () => {
      const api = new MockCostApi();
      const split = api.queryCommitmentCoverage.bind(api);
      let answer: () => void = () => undefined;
      const coverage = vi.spyOn(api, 'queryCommitmentCoverage').mockImplementation(params => (params.plan === undefined
        ? split(params)
        : new Promise((resolve) => { answer = () => { resolve(mockCommitmentCoverageResult(params.dateRange, params.groupBy, params.filters, params.plan)); }; })));
      const planReads = (): number => coverage.mock.calls.filter(([params]) => params.plan !== undefined).length;
      const { user } = renderCommitments(api);
      await loaded();
      await user.click(within(plans()).getByRole('button', { name: 'Compute' }));
      const compute = within(plans()).getByRole('button', { name: 'Compute' });
      await waitFor(() => { expect(compute.getAttribute('aria-busy')).toBe('true'); });
      expect(within(plans()).getByRole('button', { name: 'Database' }).getAttribute('aria-busy')).toBe('false');
      // The other plans cannot be pressed meanwhile. The one pressed keeps the
      // focus, which a disabled button loses, and takes no second press.
      expect(within(plans()).getByRole('button', { name: 'Database' })).toHaveProperty('disabled', true);
      expect(compute).toHaveProperty('disabled', false);
      expect(compute.getAttribute('aria-disabled')).toBe('true');
      expect(document.activeElement).toBe(compute);
      await user.click(compute);
      expect(planReads()).toBe(1);
      answer();
      await waitFor(() => { expect(compute.getAttribute('aria-pressed')).toBe('true'); });
      expect(compute.getAttribute('aria-busy')).toBe('false');
      expect(compute.getAttribute('aria-disabled')).toBe('false');
    });

    it('takes back the services a plan set when its pressed button is pressed again', async () => {
      const api = new MockCostApi();
      const overview = vi.spyOn(api, 'queryCommitments');
      const { user } = renderCommitments(api);
      await loaded();
      await user.click(within(plans()).getByRole('button', { name: 'Compute' }));
      await waitFor(() => { expect(within(plans()).getByRole('button', { name: 'Compute' }).getAttribute('aria-pressed')).toBe('true'); });
      await user.click(within(plans()).getByRole('button', { name: 'Compute' }));
      await waitFor(() => { expect(within(plans()).getByRole('button', { name: 'Compute' }).getAttribute('aria-pressed')).toBe('false'); });
      expect(screen.queryByRole('button', { name: `Service: ${EC2}` })).toBeNull();
      expect(overview).toHaveBeenLastCalledWith({ dateRange, granularity: 'daily', filters: undefined, origin: 'commitments:overview' });
    });

    it('says so when no service a plan covers has eligible usage, and sets no filter', async () => {
      const api = new MockCostApi();
      const overview = vi.spyOn(api, 'queryCommitments');
      const { user } = renderCommitments(api);
      await loaded();
      await user.click(within(plans()).getByRole('button', { name: 'SageMaker' }));
      expect(await screen.findByText('No eligible usage of a service a SageMaker savings plan covers in this period.')).toBeDefined();
      expect(overview).toHaveBeenCalledOnce();
      expect(within(plans()).getByRole('button', { name: 'SageMaker' }).getAttribute('aria-pressed')).toBe('false');
    });

    it('says why a plan filter could not be worked out', async () => {
      const api = new MockCostApi();
      const split = api.queryCommitmentCoverage.bind(api);
      vi.spyOn(api, 'queryCommitmentCoverage').mockImplementation(params => (params.plan === undefined
        ? split(params)
        : Promise.reject(new Error("Error invoking remote method 'query:commitment-coverage': Error: The query engine stopped unexpectedly"))));
      const { user } = renderCommitments(api);
      await loaded();
      await user.click(within(plans()).getByRole('button', { name: 'Compute' }));
      expect(await screen.findByText(/The Compute filter could not be worked out: .*The query engine stopped unexpectedly/)).toBeDefined();
    });

    // The services are those of the period: over other days the plan would set
    // others, so what it left is a plain service filter there.
    it('marks no plan on once the range changes, the service filter staying', async () => {
      const { user } = renderCommitments();
      await loaded();
      await user.click(within(plans()).getByRole('button', { name: 'Compute' }));
      await waitFor(() => { expect(within(plans()).getByRole('button', { name: 'Compute' }).getAttribute('aria-pressed')).toBe('true'); });
      await user.click(screen.getByRole('button', { name: 'Last 30 days' }));
      await user.click(screen.getByRole('button', { name: 'Last 90 days' }));
      await waitFor(() => { expect(within(plans()).getByRole('button', { name: 'Compute' }).getAttribute('aria-pressed')).toBe('false'); });
      expect(within(screen.getByRole('group', { name: 'Filter usage' })).getByRole('button', { name: `Service: ${EC2}` })).toBeDefined();
    });

    // The cancel a new filter sends cannot stop an answer already on its way
    // back: the click it answers is moot all the same.
    it('drops a plan\'s answer that arrives after the filters changed', async () => {
      const RDS = 'Amazon Relational Database Service';
      const api = new MockCostApi();
      const split = api.queryCommitmentCoverage.bind(api);
      let answer: () => void = () => undefined;
      vi.spyOn(api, 'queryCommitmentCoverage').mockImplementation(params => (params.plan === undefined
        ? split(params)
        : new Promise((resolve) => { answer = () => { resolve(mockCommitmentCoverageResult(params.dateRange, params.groupBy, params.filters, params.plan)); }; })));
      const { user } = renderCommitments(api);
      await loaded();
      const section = await screen.findByRole('region', { name: 'Coverage by service' });
      await user.click(within(plans()).getByRole('button', { name: 'Compute' }));
      await user.click(await within(section).findByRole('button', { name: RDS }));
      const row = screen.getByRole('group', { name: 'Filter usage' });
      await waitFor(() => { expect(within(row).getByRole('button', { name: `Service: ${RDS}` })).toBeDefined(); });
      answer();
      await waitFor(() => { expect(within(plans()).getByRole('button', { name: 'Database' })).toHaveProperty('disabled', false); });
      expect(within(row).getByRole('button', { name: `Service: ${RDS}` })).toBeDefined();
      expect(within(plans()).getByRole('button', { name: 'Compute' }).getAttribute('aria-pressed')).toBe('false');
    });

    it('offers no plan filter where no dimension filters by service', async () => {
      const api = new MockCostApi();
      const dimensions = await api.getDimensions();
      vi.spyOn(api, 'getDimensions').mockResolvedValue(dimensions.filter(d => !('field' in d) || d.field !== 'service'));
      renderCommitments(api);
      await loaded();
      expect(screen.getByRole('group', { name: 'Filter usage' })).toBeDefined();
      expect(screen.queryByRole('toolbar', { name: 'Covered by a savings plan:' })).toBeNull();
    });
  });

  describe('the nudge toward the hourly view', () => {
    it('offers the hourly view beside the toggle where hourly data is synced, and goes once there', async () => {
      const api = new HourlyApi();
      const overview = vi.spyOn(api, 'queryCommitments');
      const { user } = renderCommitments(api);
      await loaded();
      const note = screen.getByRole('note', { name: 'Hourly view' });
      // The toggle's Hourly, one click away: the same days, by the hour.
      await user.click(await within(note).findByRole('button', { name: 'Try hourly: usage vs commitments, hour by hour' }));
      await waitFor(() => {
        expect(overview).toHaveBeenLastCalledWith({ dateRange: { start: '2026-02-16', end: '2026-03-18' }, granularity: 'hourly', filters: undefined, origin: 'commitments:overview' });
      });
      await waitFor(() => { expect(screen.queryByRole('note', { name: 'Hourly view' })).toBeNull(); });
    });

    it('says where to add hourly data where the workspace syncs none', async () => {
      renderCommitments();
      await loaded();
      const note = screen.getByRole('note', { name: 'Hourly view' });
      expect(note.textContent).toBe('Hourly data shows usage against commitments hour by hour. Add it in Settings, Data & Sync.');
      expect(within(note).queryByRole('button')).toBeNull();
    });

    it('offers nothing where the period has no commitment', async () => {
      renderCommitments(withOverview(base => ({ ...base, totals: EMPTY_COMMITMENT_TOTALS, spot: NO_SPOT_USAGE, byType: [], series: [], commitments: [], commitmentCount: 0, endedUnused: NO_ENDED_UNUSED })));
      await waitFor(() => { expect(screen.getByText('No commitments in this period')).toBeDefined(); });
      expect(screen.queryByRole('note', { name: 'Hourly view' })).toBeNull();
    });
  });

  it('points to SP Autopilot for buying savings plans, also where the period has none', async () => {
    renderCommitments();
    await loaded();
    const pointer = screen.getByRole('complementary', { name: 'SP Autopilot' });
    expect(within(pointer).getByRole('link', { name: 'SP Autopilot on GitHub' }).getAttribute('href')).toBe('https://github.com/etiennechabert/terraform-aws-sp-autopilot');
    expect(within(pointer).getByRole('link', { name: 'Try its simulator' }).getAttribute('href')).toBe('https://etiennechabert.github.io/terraform-aws-sp-autopilot/');
    cleanup();
    renderCommitments(withOverview(base => ({ ...base, totals: EMPTY_COMMITMENT_TOTALS, spot: NO_SPOT_USAGE, byType: [], series: [], commitments: [], commitmentCount: 0, endedUnused: NO_ENDED_UNUSED })));
    await waitFor(() => { expect(screen.getByText('No commitments in this period')).toBeDefined(); });
    expect(screen.getByRole('complementary', { name: 'SP Autopilot' })).toBeDefined();
    expect(screen.queryByRole('group', { name: 'Filter usage' })).toBeNull();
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
