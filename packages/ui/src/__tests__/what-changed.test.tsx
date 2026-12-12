import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DigestParams, DigestResult, RollupStatus } from '@costgoblin/core/browser';
import { asDateString, asDollars, asEntityRef } from '@costgoblin/core/browser';
import { CostApiProvider } from '../hooks/use-cost-api.js';
import { MockCostApi, mockDigest } from '../__fixtures__/mock-api.js';
import { WhatChanged } from '../views/what-changed.js';
import type { DigestTarget } from '../views/what-changed.js';
import { pinDate } from './helpers/pin-date.js';

/** The mock workspace's newest settled day is Friday March 27 2026 (two days
 *  of freshness lag behind this clock), in a week that is still running. */
pinDate('2026-03-29T12:00:00Z');

interface Options {
  readonly api?: MockCostApi;
  readonly target?: DigestTarget;
  readonly rollupStatus?: RollupStatus;
}

function renderDigest({ api = new MockCostApi(), target, rollupStatus }: Options = {}) {
  const onEntityClick = vi.fn();
  render(
    <CostApiProvider value={api}>
      <WhatChanged target={target} onEntityClick={onEntityClick} rollupStatus={rollupStatus} />
    </CostApiProvider>,
  );
  return { api, onEntityClick };
}

function periodHeading(): Promise<HTMLElement> {
  return screen.findByRole('heading', { level: 1 });
}

function button(name: string | RegExp): HTMLElement {
  return screen.getByRole('button', { name });
}

function isDisabled(el: HTMLElement): boolean {
  return el instanceof HTMLButtonElement && el.disabled;
}

/** The list item or table row naming a value. */
async function rowOf(value: string): Promise<HTMLElement> {
  const row = (await screen.findByText(value)).closest('li, tr');
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${value}`);
  return row;
}

afterEach(cleanup);

describe('WhatChanged', () => {
  it('opens on the newest week, still running, with both lists', async () => {
    const { api } = renderDigest();
    expect(await screen.findByText('$12.3k')).toBeDefined();
    expect((await periodHeading()).textContent).toBe('W13 2026');
    expect(screen.getByText('Mar 23 to Mar 29')).toBeDefined();
    expect(screen.getByText(/\+\$800\.00 \(\+7\.0%\)/)).toBeDefined();
    expect(screen.getByText(/vs Mar 16 to Mar 22/)).toBeDefined();
    expect(screen.getByText('Through Fri, Mar 27: this week is still running, on track for about $16.3k.')).toBeDefined();
    // The running week's bar: its spend so far, and dashed above it what the
    // days left add. The weeks that are over have no dashed part.
    const strip = screen.getByLabelText('Recent periods');
    const running = within(strip).getByRole('button', { name: 'W13 2026: $12.3k so far, on track for about $16.3k' });
    expect(within(running).getByTestId('forecast-rest')).toBeDefined();
    expect(within(strip).getAllByTestId('forecast-rest')).toHaveLength(1);
    expect(screen.getByText('Dashed: what the rest of the running week adds at its recent daily rate.')).toBeDefined();

    expect(screen.getByRole('heading', { name: 'Unusual days (3)' })).toBeDefined();
    // One event, seen under two dimensions, under one day.
    const spikeDay = screen.getByRole('heading', { name: 'Wed, Mar 25' }).parentElement;
    if (spikeDay === null) throw new Error('no group for the spike day');
    expect(within(spikeDay).getByText('Amazon EC2')).toBeDefined();
    expect(within(spikeDay).getByText('prod-data')).toBeDefined();
    const ec2 = await rowOf('Amazon EC2');
    expect(within(ec2).getByText('Service')).toBeDefined();
    expect(within(ec2).getByText('$2.1k')).toBeDefined();
    expect(within(ec2).getByText('usually about $610.00')).toBeDefined();
    expect(within(ec2).getByText('+$1.5k')).toBeDefined();
    expect(within(ec2).getByRole('img', { name: 'Daily cost from Mar 18 to Mar 27' })).toBeDefined();
    // A run of two days, on the value with no name.
    const drop = screen.getByRole('heading', { name: 'Thu, Mar 26 to Fri, Mar 27' }).parentElement;
    if (drop === null) throw new Error('no group for the drop');
    expect(within(drop).getByText('(none)')).toBeDefined();
    expect(within(drop).getByText('$-780.00')).toBeDefined();

    expect(screen.getByRole('heading', { name: 'Biggest movers (4)' })).toBeDefined();
    expect(within(await rowOf('Amazon RDS')).getByText('+40.0%')).toBeDefined();
    expect(within(await rowOf('Amazon Bedrock')).getByText('New')).toBeDefined();
    expect(within(await rowOf('sandbox-old')).getByText('Gone')).toBeDefined();
    expect(screen.getByText(/by \$15\.00 or more/)).toBeDefined();
    expect(screen.getByText(/Against Mar 16 to Mar 22, by \$100\.00 or more/)).toBeDefined();

    expect(api.digestRequests).toEqual([{ granularity: 'weekly', day: undefined, origin: 'what-changed' }]);
    expect(isDisabled(button('Next week'))).toBe(true);
    expect(isDisabled(button('Latest'))).toBe(true);
  });

  it('says a running week is still running without a forecast when there is none', async () => {
    class NoForecastApi extends MockCostApi {
      override getDigest(params: DigestParams): Promise<DigestResult> {
        const digest = mockDigest(params);
        return Promise.resolve({ ...digest, history: digest.history.map((p) => ({ ...p, forecast: null })) });
      }
    }
    renderDigest({ api: new NoForecastApi() });
    expect(await screen.findByText('Through Fri, Mar 27: this week is still running.')).toBeDefined();
    expect(screen.queryByTestId('forecast-rest')).toBeNull();
    expect(screen.queryByText(/^Dashed:/)).toBeNull();
  });

  it('draws no dashed part, and no legend for one, when the days left add nothing', async () => {
    class FlatForecastApi extends MockCostApi {
      override getDigest(params: DigestParams): Promise<DigestResult> {
        const digest = mockDigest(params);
        return Promise.resolve({ ...digest, history: digest.history.map((p) => ({ ...p, forecast: p.forecast === null ? null : p.total })) });
      }
    }
    renderDigest({ api: new FlatForecastApi() });
    expect(await screen.findByText('Through Fri, Mar 27: this week is still running, on track for about $12.3k.')).toBeDefined();
    expect(screen.queryByTestId('forecast-rest')).toBeNull();
    expect(screen.queryByText(/^Dashed:/)).toBeNull();
  });

  it('steps back and forth a week at a time, and back to the latest', async () => {
    const { api } = renderDigest();
    await screen.findByText('$12.3k');
    fireEvent.click(button('Previous week'));
    expect(await screen.findByText('$11.6k')).toBeDefined();
    expect((await periodHeading()).textContent).toBe('W12 2026');
    expect(api.digestRequests.at(-1)).toMatchObject({ granularity: 'weekly', day: '2026-03-16' });
    expect(screen.queryByText(/still running/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Wed, Mar 18' })).toBeDefined();

    fireEvent.click(button('Previous week'));
    expect(await screen.findByText('$10.9k')).toBeDefined();
    fireEvent.click(button('Next week'));
    expect(await screen.findByText('$11.6k')).toBeDefined();
    fireEvent.click(button('Latest'));
    expect(await screen.findByText('$12.3k')).toBeDefined();
    expect(api.digestRequests.at(-1)).toMatchObject({ day: undefined });
  });

  it('cancels the scan of the period it leaves, not the one it opens on', async () => {
    const { api } = renderDigest();
    const cancel = vi.spyOn(api, 'cancelPendingQueries');
    await screen.findByText('$12.3k');
    expect(cancel).not.toHaveBeenCalled();
    fireEvent.click(button('Previous week'));
    await screen.findByText('$11.6k');
    expect(cancel).toHaveBeenCalledOnce();
    fireEvent.click(button('Monthly'));
    await screen.findByRole('heading', { level: 1, name: 'Mar 2026' });
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('jumps to a period from the strip, the shown one marked', async () => {
    const { api } = renderDigest();
    await screen.findByText('$12.3k');
    const strip = screen.getByLabelText('Recent periods');
    expect(within(strip).getAllByRole('button')).toHaveLength(6);
    expect(within(strip).getByRole('button', { name: 'W13 2026: $12.3k so far, on track for about $16.3k' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(strip).getByRole('button', { name: 'W10 2026: $10.2k' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'W10 2026' })).toBeDefined();
    expect(api.digestRequests.at(-1)).toMatchObject({ day: '2026-03-02' });
    // The strip stays while the next period loads.
    expect(within(screen.getByLabelText('Recent periods')).getByRole('button', { name: /^W10 2026/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('switches between weeks and months on the days in view', async () => {
    const { api } = renderDigest();
    await screen.findByText('$12.3k');
    fireEvent.click(button('Monthly'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Mar 2026' })).toBeDefined();
    expect(api.digestRequests.at(-1)).toEqual({ granularity: 'monthly', day: undefined, origin: 'what-changed' });
    expect(await screen.findByText('Through Fri, Mar 27: this month is still running, on track for about $14.1k.')).toBeDefined();
    expect(screen.getByText(/Nothing|Against Feb 1 to Feb 28/)).toBeDefined();

    fireEvent.click(button('Previous month'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Feb 2026' })).toBeDefined();
    // Back to weeks: the last week of the month in view.
    fireEvent.click(button('Weekly'));
    expect(await screen.findByRole('heading', { level: 1, name: 'W9 2026' })).toBeDefined();
    expect(api.digestRequests.at(-1)).toMatchObject({ granularity: 'weekly', day: '2026-02-28' });
    // And to months again: the month that week starts in.
    fireEvent.click(button('Monthly'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Feb 2026' })).toBeDefined();
    expect(api.digestRequests.at(-1)).toMatchObject({ granularity: 'monthly', day: '2026-02-23' });
    fireEvent.click(button('Monthly'));
    expect(api.digestRequests.filter((r) => r.granularity === 'monthly')).toHaveLength(3);
  });

  it('goes back to weeks on the newest week with data when the data ends before the cutoff', async () => {
    // Last synced a week ago: the data ends on March 20, where this window
    // works the freshness cutoff out as March 27.
    class StaleApi extends MockCostApi {
      override getDigest(params: DigestParams): Promise<DigestResult> {
        return super.getDigest(params).then((digest) => ({ ...digest, newestDay: asDateString('2026-03-20') }));
      }
    }
    const { api } = renderDigest({ api: new StaleApi(), target: { granularity: 'monthly', day: asDateString('2026-03-10') } });
    expect(await screen.findByText('$10.1k')).toBeDefined();
    fireEvent.click(button('Weekly'));
    expect(await screen.findByRole('heading', { level: 1, name: 'W12 2026' })).toBeDefined();
    expect(api.digestRequests.at(-1)).toMatchObject({ granularity: 'weekly', day: '2026-03-20' });
  });

  it('filters both lists by direction and by dimension', async () => {
    renderDigest();
    await screen.findByText('Amazon EC2');
    fireEvent.click(button('Decreases'));
    expect(screen.queryByText('Amazon EC2')).toBeNull();
    expect(screen.getByText('(none)')).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Unusual days (1)' })).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Biggest movers (2)' })).toBeDefined();
    expect(screen.getByText('platform')).toBeDefined();
    expect(screen.queryByText('Amazon RDS')).toBeNull();

    fireEvent.click(button('Service'));
    expect(screen.getByText('Nothing unusual this week.')).toBeDefined();
    expect(screen.getByText('Nothing moved that much this week.')).toBeDefined();
    fireEvent.click(button('Increases'));
    expect(screen.getByText('Amazon EC2')).toBeDefined();
    expect(screen.queryByText('prod-data')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Biggest movers (2)' })).toBeDefined();
    fireEvent.click(button('All dimensions'));
    fireEvent.click(button('All'));
    expect(screen.getByText('prod-data')).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Biggest movers (4)' })).toBeDefined();
  });

  it('lists the ten biggest movers until asked for all of them', async () => {
    class ManyMoversApi extends MockCostApi {
      override getDigest(params: DigestParams): Promise<DigestResult> {
        const digest = mockDigest(params);
        const [first] = digest.movers;
        if (first === undefined) return Promise.resolve(digest);
        return Promise.resolve({
          ...digest,
          movers: Array.from({ length: 13 }, (_, i) => ({ ...first, entity: asEntityRef(`service-${String(i + 1)}`), delta: asDollars(1300 - i * 100) })),
        });
      }
    }
    renderDigest({ api: new ManyMoversApi() });
    expect(await screen.findByRole('heading', { name: 'Biggest movers (13)' })).toBeDefined();
    expect(screen.getByText('service-10')).toBeDefined();
    expect(screen.queryByText('service-11')).toBeNull();
    fireEvent.click(button('Show all 13'));
    expect(screen.getByText('service-13')).toBeDefined();
    fireEvent.click(button('Show the 10 biggest'));
    expect(screen.queryByText('service-11')).toBeNull();
    // Four movers need no button.
    cleanup();
    renderDigest();
    await screen.findByText('Amazon RDS');
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });

  it('opens a value\'s detail, except for the value with no name', async () => {
    const { onEntityClick } = renderDigest();
    fireEvent.click(await screen.findByRole('button', { name: 'Amazon EC2' }));
    expect(onEntityClick).toHaveBeenLastCalledWith('Amazon EC2', 'service');
    fireEvent.click(screen.getByRole('button', { name: 'platform' }));
    expect(onEntityClick).toHaveBeenLastCalledWith('platform', 'tag_team');
    expect(screen.queryByRole('button', { name: '(none)' })).toBeNull();
  });

  it('opens on the period a notification named', async () => {
    const { api } = renderDigest({ target: { granularity: 'monthly', day: asDateString('2026-01-20') } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Jan 2026' })).toBeDefined();
    expect(api.digestRequests).toEqual([{ granularity: 'monthly', day: '2026-01-20', origin: 'what-changed' }]);
    expect(isDisabled(button('Next month'))).toBe(false);
  });

  it('stops at the oldest period with data, which has nothing to compare with', async () => {
    renderDigest({ target: { granularity: 'monthly', day: asDateString('2025-10-10') } });
    expect(await screen.findByText('No earlier data to compare with.')).toBeDefined();
    expect(screen.getByText('There is no earlier month of data to compare this one with.')).toBeDefined();
    expect(screen.queryByText(/Nothing moved/)).toBeNull();
    expect(isDisabled(button('Previous month'))).toBe(true);
  });

  it('says so when the period, or the workspace, has no data', async () => {
    class EmptyPeriodApi extends MockCostApi {
      override getDigest(params: DigestParams): Promise<DigestResult> {
        return Promise.resolve({ ...mockDigest(params), comparedThrough: null, previous: null, previousTotal: null, total: asDollars(0), unusual: [], movers: [] });
      }
    }
    renderDigest({ api: new EmptyPeriodApi() });
    expect(await screen.findByText('No settled data for this week yet.')).toBeDefined();
    expect(screen.queryByRole('heading', { name: /Unusual days/ })).toBeNull();
    cleanup();

    class NoDataApi extends MockCostApi {
      override getDigest(params: DigestParams): Promise<DigestResult> {
        return Promise.resolve({ ...mockDigest(params), comparedThrough: null, history: [], newestDay: null, oldestDay: null });
      }
    }
    renderDigest({ api: new NoDataApi() });
    expect(await screen.findByText('No billing data yet. Sync some to see what changed.')).toBeDefined();
    expect(screen.queryByLabelText('Recent periods')).toBeNull();
  });

  it('shows why a digest could not be loaded', async () => {
    class FailingApi extends MockCostApi {
      override getDigest(): Promise<DigestResult> {
        return Promise.reject(new Error("Error invoking remote method 'digest:get': Error: The query engine stopped unexpectedly."));
      }
    }
    renderDigest({ api: new FailingApi() });
    expect(await screen.findByText(/The query engine stopped unexpectedly\./)).toBeDefined();
  });

  it('waits for the rollup of the months it reads instead of scanning raw', async () => {
    const computing: RollupStatus = { state: 'computing', done: 1, total: 3, periods: ['2026-03', '2026-02', '2026-01'], active: ['2026-02'] };
    const { api } = renderDigest({ rollupStatus: computing });
    expect(await screen.findByText('Preparing your cost data')).toBeDefined();
    expect(api.digestRequests).toEqual([]);
    cleanup();
    // Months the digest does not read being rebuilt do not hold it back.
    const elsewhere: RollupStatus = { state: 'computing', done: 0, total: 1, periods: ['2025-06'], active: ['2025-06'] };
    renderDigest({ rollupStatus: elsewhere });
    expect(await screen.findByText('$12.3k')).toBeDefined();
    cleanup();
    // The strip's months count too: a month's strip reaches a year back,
    // where its scan stops nine weeks before the month.
    const { api: monthly } = renderDigest({ rollupStatus: elsewhere, target: { granularity: 'monthly', day: null } });
    expect(await screen.findByText('Preparing your cost data')).toBeDefined();
    expect(monthly.digestRequests).toEqual([]);
  });

  it('gates on the months around the digest\'s newest day once it knows it', async () => {
    // The last sync is old: the data ends on January 28, two months before
    // this window's own guess of the newest day.
    const newest = asDateString('2026-01-28');
    class StaleApi extends MockCostApi {
      override getDigest(params: DigestParams): Promise<DigestResult> {
        this.digestRequests.push(params);
        return Promise.resolve({ ...mockDigest({ ...params, day: params.day ?? newest }), newestDay: newest });
      }
    }
    const api = new StaleApi();
    const page = (rollupStatus: RollupStatus) => (
      <CostApiProvider value={api}>
        <WhatChanged rollupStatus={rollupStatus} />
      </CostApiProvider>
    );
    const { rerender } = render(page({ state: 'ready', periods: 3 }));
    // While loading, the heading is this window's guess (W13).
    expect(await screen.findByRole('heading', { level: 1, name: 'W5 2026' })).toBeDefined();
    // November is read by the digest of late January, not by one of late March.
    rerender(page({ state: 'computing', done: 0, total: 1, periods: ['2025-11'], active: ['2025-11'] }));
    expect(await screen.findByText('Preparing your cost data')).toBeDefined();
    expect(api.digestRequests).toHaveLength(1);
  });

  it('marks the findings seen, and turns the notification off and on', async () => {
    const { api } = renderDigest();
    const toggle = await screen.findByRole('checkbox', { name: 'Notify me when a sync finds unusual spend' });
    expect(api.digestSeenCalls).toBe(1);
    expect(toggle).toHaveProperty('checked', true);
    fireEvent.click(toggle);
    expect(api.digestNotificationChoices).toEqual([false]);
    await waitFor(() => { expect(toggle).toHaveProperty('checked', false); });
    // A change made elsewhere reaches the open page.
    api.emitDigestEvent({ type: 'status', status: { notificationsEnabled: true, unseen: 0 } });
    await waitFor(() => { expect(toggle).toHaveProperty('checked', true); });
    api.emitDigestEvent({ type: 'open', granularity: 'weekly', day: asDateString('2026-03-02') });
    expect(toggle).toHaveProperty('checked', true);
  });
});
