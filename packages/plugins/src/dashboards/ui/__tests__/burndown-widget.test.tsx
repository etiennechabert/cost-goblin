import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { asDateString, asDollars, asHourString } from '@costgoblin/core/browser';
import type { DateRange, ForecastParams, ForecastResult } from '@costgoblin/core/browser';
import { BurndownWidget } from '../widgets/burndown-widget.js';
import { CostApiProvider, FlatDailyApi, PaletteProvider, findBurndownSubtitle, pinDate, setReducedMotion } from '@costgoblin/ui/testing';
import type { CalendarPeriod, MockCostApi } from '@costgoblin/ui/testing';

afterEach(cleanup);

// Hold the coin-rain loader still (see packages/plugins/src/dashboards/ui/__tests__/new-widgets.test.tsx).
beforeEach(() => { setReducedMotion(true); });

describe('burndown widget forecast', () => {
  // Lag 2 days: the newest readable day is March 13.
  pinDate('2026-03-15T12:00:00Z');

  const range = (start: string, end: string): DateRange => ({ start: asDateString(start), end: asDateString(end) });
  // "This month" as the date picker hands it over, and the 13 days before it.
  const MARCH_TO_DATE = range('2026-03-01', '2026-03-13');
  const BEFORE_MARCH = range('2026-02-16', '2026-02-28');
  const FEBRUARY = range('2026-02-01', '2026-02-28');
  const JANUARY = range('2026-01-01', '2026-01-31');

  // What the date picker reports with "This month" on March 15.
  const THIS_MONTH: CalendarPeriod = { period: range('2026-03-01', '2026-03-31'), previous: FEBRUARY };

  interface BurndownOptions { readonly budget?: number; readonly calendarPeriod?: CalendarPeriod }

  function burndown(api: MockCostApi, dateRange: DateRange, previousDateRange: DateRange, { budget, calendarPeriod }: BurndownOptions = {}) {
    return (
      <PaletteProvider>
        <CostApiProvider value={api}>
          <BurndownWidget
            spec={{ id: 'bd', type: 'burndown', size: 'large', ...(budget === undefined ? {} : { budget }) }}
            dateRange={dateRange}
            previousDateRange={previousDateRange}
            compareEnabled={false}
            calendarPeriod={calendarPeriod}
            granularity="daily"
            globalFilters={{}}
            dimensions={[]}
            onSetFilter={() => undefined}
          />
        </CostApiProvider>
      </PaletteProvider>
    );
  }

  function renderBurndown(api: MockCostApi, dateRange: DateRange, previousDateRange: DateRange, options: BurndownOptions = {}) {
    return render(burndown(api, dateRange, previousDateRange, options));
  }

  /** Days that differ: with 18 days left at the $100 median day, the low and
   *  high days of the last four weeks put the month at $2.7k to $4.0k around
   *  $3.1k. */
  class UnevenDaysApi extends FlatDailyApi {
    override async queryForecast(params: ForecastParams): Promise<ForecastResult> {
      const result = await super.queryForecast(params);
      if (result.forecast.status !== 'projected') return result;
      return { ...result, forecast: { ...result.forecast, lowRate: asDollars(80), highRate: asDollars(150) } };
    }
  }

  it('paces This month over the whole month: projected to its last day, against last month', async () => {
    const api = new FlatDailyApi('2026-03-13');
    const { container } = renderBurndown(api, MARCH_TO_DATE, BEFORE_MARCH, { budget: 3000, calendarPeriod: THIS_MONTH });
    // 13 days at $100, then 18 days left at the $100 median day.
    expect(await findBurndownSubtitle('Projected $3.1k · $100.00 over')).toBeDefined();
    expect(await screen.findByText('Projection')).toBeDefined();
    // Days that all cost the same leave a range with no height: it has no
    // outline, which would run along the dashed projection line.
    await waitFor(() => { expect(container.querySelector('[data-testid="burndown-projection-range"]')?.getAttribute('stroke')).toBe('none'); });
    // The axis ends on the month's last day, and the comparison is February.
    expect(await screen.findByText('Mar 31')).toBeDefined();
    expect(api.rangeOf('widget:burndown')).toEqual(MARCH_TO_DATE);
    expect(api.rangeOf('widget:burndown/prev')).toEqual(FEBRUARY);
    expect(api.forecastCalls).toEqual([{ dateRange: range('2026-03-01', '2026-03-31'), filters: {}, origin: 'widget:burndown/forecast' }]);
  });

  it('writes the likely range beside the projection, and outlines it on the chart', async () => {
    const { container } = renderBurndown(new UnevenDaysApi('2026-03-13'), MARCH_TO_DATE, BEFORE_MARCH, { budget: 3000, calendarPeriod: THIS_MONTH });
    // $1,300 so far, then 18 days left at $80, $100 or $150.
    expect(await findBurndownSubtitle('Projected $3.1k · likely $2.7k to $4.0k · $100.00 over')).toBeDefined();
    // On a long axis the range is a few pixels tall: its outline keeps it in sight.
    await waitFor(() => { expect(container.querySelector('[data-testid="burndown-projection-range"]')?.getAttribute('stroke')).toContain('/ 0.4'); });
  });

  it('says in the header how the period stands against its budget', async () => {
    // $1,300 so far, then 18 days left at $80, $100 or $150: $2.7k to $4.0k around $3.1k.
    const gap = (): HTMLElement => screen.getByTestId('burndown-budget-gap');

    // The projection fits, the high end of its range does not: at risk.
    const atRisk = renderBurndown(new UnevenDaysApi('2026-03-13'), MARCH_TO_DATE, BEFORE_MARCH, { budget: 3500, calendarPeriod: THIS_MONTH });
    await findBurndownSubtitle('Projected $3.1k · likely $2.7k to $4.0k · $400.00 under, up to $500.00 over');
    expect(gap().className).toContain('text-warning');
    atRisk.unmount();

    // Even the high end fits: on track.
    const onTrack = renderBurndown(new UnevenDaysApi('2026-03-13'), MARCH_TO_DATE, BEFORE_MARCH, { budget: 4500, calendarPeriod: THIS_MONTH });
    await findBurndownSubtitle('Projected $3.1k · likely $2.7k to $4.0k · $1.4k under');
    expect(gap().className).toContain('text-positive');
    onTrack.unmount();

    // The projection itself is over.
    renderBurndown(new UnevenDaysApi('2026-03-13'), MARCH_TO_DATE, BEFORE_MARCH, { budget: 3000, calendarPeriod: THIS_MONTH });
    await findBurndownSubtitle('Projected $3.1k · likely $2.7k to $4.0k · $100.00 over');
    expect(gap().className).toContain('text-negative');
  });

  it('paces the period the picker reported, whichever the range could be read as', async () => {
    // On March 15, This quarter and This year hand over the same days.
    const toDate = range('2026-01-01', '2026-03-13');
    const before = range('2025-10-20', '2025-12-31');
    const year = new FlatDailyApi('2026-03-13');
    renderBurndown(year, toDate, before, { calendarPeriod: { period: range('2026-01-01', '2026-12-31'), previous: range('2025-01-01', '2025-12-31') } });
    // 72 days at $100, then 293 days left.
    expect(await screen.findByText('Projected $36.5k')).toBeDefined();
    expect(year.rangeOf('widget:burndown/prev')).toEqual(range('2025-01-01', '2025-12-31'));

    const quarter = new FlatDailyApi('2026-03-13');
    renderBurndown(quarter, toDate, before, { calendarPeriod: { period: range('2026-01-01', '2026-03-31'), previous: range('2025-10-01', '2025-12-31') } });
    expect(await screen.findByText('Projected $9.0k')).toBeDefined();
    expect(quarter.rangeOf('widget:burndown/prev')).toEqual(range('2025-10-01', '2025-12-31'));
  });

  it('carries the line to the newest day with data when the last days had no spend', async () => {
    class QuietTailApi extends FlatDailyApi {
      override async queryForecast(): Promise<ForecastResult> {
        // The workspace has data through March 13, though this scope last spent on the 10th.
        const result = await super.queryForecast({ dateRange: range('2026-03-01', '2026-03-31'), filters: {} });
        return { ...result, asOf: asDateString('2026-03-13') };
      }
    }
    const { container } = renderBurndown(new QuietTailApi('2026-03-10'), MARCH_TO_DATE, BEFORE_MARCH, { calendarPeriod: THIS_MONTH });
    // $1,000 so far; the forecast read 21 days left at $100 from the 10th.
    expect(await screen.findByText('Projected $3.1k')).toBeDefined();
    await waitFor(() => { expect(container.querySelector('circle')).not.toBeNull(); });
    // The line's last point sits on day 13 of 31, not day 10: 12/30 of the plot width.
    const circle = container.querySelector('circle');
    const hit = container.querySelector('[data-testid="burndown-hit-area"]');
    const x = Number(circle?.getAttribute('cx')) - Number(hit?.getAttribute('x'));
    expect(x / Number(hit?.getAttribute('width'))).toBeCloseTo(12 / 30, 6);
  });

  it('projects a range that runs past the newest day as picked, against the days before it', async () => {
    // A Monthly selection spans whole months: January to March, 72 days in.
    const api = new FlatDailyApi('2026-03-13');
    const quarter = range('2026-01-01', '2026-03-31');
    const before = range('2025-10-03', '2025-12-31');
    renderBurndown(api, quarter, before);
    expect(await screen.findByText('Projected $9.0k')).toBeDefined();
    expect(api.rangeOf('widget:burndown/prev')).toEqual(before);
  });

  it('shows the total, not a projection, for a range that is over', async () => {
    const api = new FlatDailyApi('2026-03-13');
    renderBurndown(api, FEBRUARY, JANUARY, { budget: 3000 });
    expect(await findBurndownSubtitle('Total $2.8k · $200.00 under')).toBeDefined();
    expect(screen.queryByText('Projection')).toBeNull();
    expect(api.rangeOf('widget:burndown/prev')).toEqual(JANUARY);
    // Nor for a range that ends today without a calendar period picked: the
    // last 30 days, or the same days as This month picked by hand.
    const lastThirty = new FlatDailyApi('2026-03-13');
    renderBurndown(lastThirty, range('2026-02-12', '2026-03-13'), range('2026-01-13', '2026-02-11'));
    expect(await screen.findByText('Total $3.0k')).toBeDefined();
    const byHand = new FlatDailyApi('2026-03-13');
    renderBurndown(byHand, MARCH_TO_DATE, BEFORE_MARCH);
    expect(await screen.findByText('Total $1.3k')).toBeDefined();
    expect(byHand.rangeOf('widget:burndown/prev')).toEqual(BEFORE_MARCH);
  });

  it('compares a window zoomed to hours with the hours before it, and reads again when only the hours move', async () => {
    const api = new FlatDailyApi('2026-03-13');
    const hours = (startHour: string, endHour: string): DateRange => ({
      ...range('2026-03-10', '2026-03-10'),
      startHour: asHourString(`2026-03-10 ${startHour}`),
      endHour: asHourString(`2026-03-10 ${endHour}`),
    });
    const morning = hours('08:00:00', '11:00:00');
    const afternoon = hours('12:00:00', '15:00:00');
    const evening = hours('16:00:00', '19:00:00');
    const startHours = (origin: string): (string | undefined)[] =>
      api.dailyCalls.filter(c => c.origin === origin).map(c => c.dateRange.startHour);

    const { rerender } = renderBurndown(api, afternoon, morning);
    // The comparison keeps its hour bounds: the four hours before, not the whole day.
    await waitFor(() => { expect(api.dailyCalls.find(c => c.origin === 'widget:burndown/prev')?.dateRange).toEqual(morning); });

    // The same day, four hours later.
    rerender(burndown(api, evening, afternoon));
    await waitFor(() => {
      expect(startHours('widget:burndown')).toEqual(['2026-03-10 12:00:00', '2026-03-10 16:00:00']);
      expect(startHours('widget:burndown/prev')).toEqual(['2026-03-10 08:00:00', '2026-03-10 12:00:00']);
    });
  });

  it('keeps the chart, without a projection, when the forecast fails', async () => {
    class NoForecastApi extends FlatDailyApi {
      override queryForecast(): Promise<ForecastResult> {
        return Promise.reject(new Error("Error invoking remote method 'query:forecast': Error: boom"));
      }
    }
    renderBurndown(new NoForecastApi('2026-03-13'), MARCH_TO_DATE, BEFORE_MARCH, { calendarPeriod: THIS_MONTH });
    expect(await screen.findByText('Pacing')).toBeDefined();
    expect(await screen.findByTestId('burndown-hit-area')).toBeDefined();
    expect(screen.queryByText('Projection')).toBeNull();
  });
});
