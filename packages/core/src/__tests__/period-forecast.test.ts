import { describe, it, expect } from 'vitest';
import { computeForecast } from '../forecast/compute-forecast.js';
import type { DailyTotalsReader } from '../forecast/compute-forecast.js';
import { forecastPeriod } from '../forecast/period-forecast.js';
import type { ForecastDay, PeriodForecast } from '../forecast/period-forecast.js';
import { asDateString, asDimensionId, asTagValue } from '../types/branded.js';

const DAY_MS = 86_400_000;

function range(start: string, end: string) {
  return { start: asDateString(start), end: asDateString(end) };
}

/** `count` consecutive days from `start`, costing `totalOf(i)` each. */
function series(start: string, count: number, totalOf: (i: number) => number): ForecastDay[] {
  const startMs = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) => ({
    date: new Date(startMs + i * DAY_MS).toISOString().slice(0, 10),
    total: totalOf(i),
  }));
}

function projected(forecast: PeriodForecast): Extract<PeriodForecast, { status: 'projected' }> {
  if (forecast.status !== 'projected') throw new Error(`expected a projection, got ${forecast.status}`);
  return forecast;
}

describe('forecastPeriod', () => {
  it('adds the median day of the last week for each day left to the spend so far', () => {
    // May at 100 a day, then June 1-10 at 200 a day: the last 7 days are all 200.
    const days = [...series('2026-05-01', 31, () => 100), ...series('2026-06-01', 10, () => 200)];
    const f = projected(forecastPeriod({ days, period: range('2026-06-01', '2026-06-30'), asOf: asDateString('2026-06-10') }));
    expect(f.actual).toBe(2000);
    expect(f.elapsedDays).toBe(10);
    expect(f.remainingDays).toBe(20);
    expect(f.dailyRate).toBe(200);
    expect(f.basisDays).toBe(7);
    expect(f.total).toBe(6000);
  });

  it('keeps a one-off charge in the spend so far without projecting it onto the days left', () => {
    // A 5,000 purchase on the 1st: a straight run rate would project (5,300 / 4) * 30.
    const days = [
      ...series('2026-05-01', 31, () => 100),
      { date: '2026-06-01', total: 5100 },
      ...series('2026-06-02', 3, () => 100),
    ];
    const f = projected(forecastPeriod({ days, period: range('2026-06-01', '2026-06-30'), asOf: asDateString('2026-06-04') }));
    expect(f.actual).toBe(5400);
    expect(f.dailyRate).toBe(100);
    expect(f.total).toBe(5400 + 26 * 100);
  });

  it('reads the run rate from the days before the period while the period is young', () => {
    const days = [...series('2026-05-01', 31, () => 100), { date: '2026-06-01', total: 130 }];
    const f = projected(forecastPeriod({ days, period: range('2026-06-01', '2026-06-30'), asOf: asDateString('2026-06-01') }));
    expect(f.basisDays).toBe(7);
    expect(f.dailyRate).toBe(100);
    expect(f.total).toBe(130 + 29 * 100);
  });

  it('counts a day with no spend inside the run-rate window as zero', () => {
    // Spend every other day: 4 of the last 7 days are absent, so the median day is 0.
    const days = series('2026-06-01', 10, i => i).filter((_, i) => i % 2 === 1).map(d => ({ ...d, total: 50 }));
    const f = projected(forecastPeriod({ days, period: range('2026-06-01', '2026-06-30'), asOf: asDateString('2026-06-11') }));
    expect(f.dailyRate).toBe(0);
    expect(f.total).toBe(f.actual);
  });

  it('never reaches back past the first day it was given', () => {
    // Three days of history in all: the window is those three days, not seven with four zeros.
    const days = series('2026-06-01', 3, () => 90);
    const f = projected(forecastPeriod({ days, period: range('2026-06-01', '2026-06-30'), asOf: asDateString('2026-06-03') }));
    expect(f.basisDays).toBe(3);
    expect(f.dailyRate).toBe(90);
    expect(f.total).toBe(270 + 27 * 90);
  });

  it('counts the days from historyStart on as days with no spend', () => {
    // A fee charged on the 1st of each month, and nothing else: the only day
    // given is the charge itself, in a workspace with data since March 19.
    const days = [{ date: '2026-04-01', total: 900 }];
    const period = range('2026-04-01', '2026-04-30');
    const f = projected(forecastPeriod({ days, period, asOf: asDateString('2026-04-01'), historyStart: asDateString('2026-03-19') }));
    expect(f.basisDays).toBe(7);
    expect(f.dailyRate).toBe(0);
    expect(f.total).toBe(900);
    // A history that starts after the first day given changes nothing.
    const later = projected(forecastPeriod({ days, period, asOf: asDateString('2026-04-01'), historyStart: asDateString('2026-04-01') }));
    expect(later.basisDays).toBe(1);
  });

  it('ignores days after asOf, which are still being consolidated', () => {
    const days = [...series('2026-06-01', 10, () => 100), { date: '2026-06-11', total: 3 }, { date: '2026-06-12', total: 1 }];
    const f = projected(forecastPeriod({ days, period: range('2026-06-01', '2026-06-30'), asOf: asDateString('2026-06-10') }));
    expect(f.actual).toBe(1000);
    expect(f.total).toBe(3000);
  });

  it('gives a range from the 10th and 90th percentile day of the last four weeks', () => {
    // 28 days costing 1..28, then asOf is the last of them.
    const days = series('2026-05-04', 28, i => i + 1);
    const f = projected(forecastPeriod({ days, period: range('2026-05-01', '2026-06-30'), asOf: asDateString('2026-05-31') }));
    expect(f.dailyRate).toBe(25); // median of 22..28
    expect(f.lowRate).toBeCloseTo(3.7, 6);
    expect(f.highRate).toBeCloseTo(25.3, 6);
    expect(f.low).toBeCloseTo(f.actual + 30 * 3.7, 6);
    expect(f.high).toBeCloseTo(f.actual + 30 * 25.3, 6);
  });

  it('widens the range to hold the run rate after a level shift', () => {
    // Three weeks at 100, then a week at 300: the 90th percentile of 28 days is 300,
    // and the 10th is 100, so the range holds the rate; a drop below both moves the low end.
    const up = [...series('2026-05-04', 21, () => 100), ...series('2026-05-25', 7, () => 300)];
    const fUp = projected(forecastPeriod({ days: up, period: range('2026-05-01', '2026-06-30'), asOf: asDateString('2026-05-31') }));
    expect(fUp.lowRate).toBe(100);
    expect(fUp.highRate).toBe(300);

    const down = [...series('2026-05-04', 24, () => 100), ...series('2026-05-28', 4, () => 10)];
    const fDown = projected(forecastPeriod({ days: down, period: range('2026-05-01', '2026-06-30'), asOf: asDateString('2026-05-31') }));
    expect(fDown.dailyRate).toBe(10);
    expect(fDown.lowRate).toBe(10);
    expect(fDown.low).toBeLessThanOrEqual(fDown.total);
    expect(fDown.high).toBeGreaterThanOrEqual(fDown.total);
  });

  it('carries credits: a negative median day lowers the forecast', () => {
    const days = series('2026-06-01', 10, () => -20);
    const f = projected(forecastPeriod({ days, period: range('2026-06-01', '2026-06-30'), asOf: asDateString('2026-06-10') }));
    expect(f.total).toBe(-600);
  });

  it('forecasts a period that has not started from the days before it', () => {
    const days = series('2026-05-01', 31, () => 100);
    const f = projected(forecastPeriod({ days, period: range('2026-06-01', '2026-06-30'), asOf: asDateString('2026-05-31') }));
    expect(f.actual).toBe(0);
    expect(f.elapsedDays).toBe(0);
    expect(f.remainingDays).toBe(30);
    expect(f.total).toBe(3000);
  });

  it('returns the actual total once asOf reaches the end of the period', () => {
    const days = series('2026-06-01', 30, () => 100);
    expect(forecastPeriod({ days, period: range('2026-06-01', '2026-06-30'), asOf: asDateString('2026-06-30') }))
      .toEqual({ status: 'complete', actual: 3000 });
    expect(forecastPeriod({ days, period: range('2026-06-01', '2026-06-30'), asOf: asDateString('2026-07-15') }))
      .toEqual({ status: 'complete', actual: 3000 });
  });

  it('has nothing to say without a day at or before asOf', () => {
    const period = range('2026-06-01', '2026-06-30');
    expect(forecastPeriod({ days: [], period, asOf: asDateString('2026-06-10') })).toEqual({ status: 'no-data' });
    expect(forecastPeriod({ days: [{ date: '2026-06-12', total: 5 }], period, asOf: asDateString('2026-06-10') }))
      .toEqual({ status: 'no-data' });
  });

  it('has nothing to say for a period that ends before it starts or an unreadable date', () => {
    const days = series('2026-06-01', 10, () => 100);
    expect(forecastPeriod({ days, period: range('2026-06-30', '2026-06-01'), asOf: asDateString('2026-06-10') }))
      .toEqual({ status: 'no-data' });
    expect(forecastPeriod({ days, period: range('2026-06-01', 'soon'), asOf: asDateString('2026-06-10') }))
      .toEqual({ status: 'no-data' });
    // June has 30 days: the 31st is not read as July 1, a day longer.
    expect(forecastPeriod({ days, period: range('2026-06-01', '2026-06-31'), asOf: asDateString('2026-06-10') }))
      .toEqual({ status: 'no-data' });
  });

  it('adds up a day listed twice and skips a day whose date does not parse', () => {
    const days = [
      { date: '2026-06-01', total: 40 },
      { date: '2026-06-01', total: 60 },
      { date: 'not-a-date', total: 999 },
      { date: '2026-06-02', total: 100 },
    ];
    const f = projected(forecastPeriod({ days, period: range('2026-06-01', '2026-06-10'), asOf: asDateString('2026-06-02') }));
    expect(f.actual).toBe(200);
    expect(f.dailyRate).toBe(100);
  });
});

describe('computeForecast', () => {
  const JUNE = range('2026-06-01', '2026-06-30');
  const TEAM = { [asDimensionId('team')]: [asTagValue('payments')] };

  /** A reader over fixed series, recording what it was asked for. */
  function reader(scoped: readonly ForecastDay[], unfiltered: readonly ForecastDay[] = scoped) {
    const reads: { start: string; end: string; filtered: boolean }[] = [];
    const read: DailyTotalsReader = (r, filters) => {
      const filtered = Object.keys(filters).length > 0;
      reads.push({ start: r.start, end: r.end, filtered });
      return Promise.resolve((filtered ? scoped : unfiltered).filter(d => d.date >= r.start && d.date <= r.end));
    };
    return { read, reads };
  }

  it('reads the period up to the cutoff plus four weeks before it, once, when nothing filters it', async () => {
    const { read, reads } = reader(series('2026-04-01', 71, () => 100)); // through June 10
    const result = await computeForecast({ period: JUNE, filters: {}, cutoff: asDateString('2026-06-10') }, read);
    expect(reads).toEqual([{ start: '2026-05-04', end: '2026-06-10', filtered: false }]);
    expect(result.asOf).toBe('2026-06-10');
    expect(projected(result.forecast).total).toBe(3000);
  });

  it('counts from the last synced day when the workspace has no newer data', async () => {
    // Nothing after June 6, though the cutoff is June 10: a stale sync, not four days at zero.
    const { read } = reader(series('2026-04-01', 67, () => 100));
    const result = await computeForecast({ period: JUNE, filters: {}, cutoff: asDateString('2026-06-10') }, read);
    expect(result.asOf).toBe('2026-06-06');
    expect(projected(result.forecast)).toMatchObject({ actual: 600, remainingDays: 24, total: 3000 });
  });

  it('counts a filtered scope that went quiet from the newest day of the whole workspace', async () => {
    // The team last spent on June 4; the workspace has data through June 10.
    const scoped = series('2026-05-01', 35, () => 50);
    const { read, reads } = reader(scoped, series('2026-04-01', 71, () => 100));
    const result = await computeForecast({ period: JUNE, filters: TEAM, cutoff: asDateString('2026-06-10') }, read);
    expect(reads).toEqual([
      { start: '2026-05-04', end: '2026-06-10', filtered: true },
      { start: '2026-05-28', end: '2026-06-10', filtered: false },
    ]);
    expect(result.asOf).toBe('2026-06-10');
    // Six of the last seven days had no spend: the median day is 0.
    expect(projected(result.forecast)).toMatchObject({ actual: 200, dailyRate: 0, total: 200 });
  });

  it('does not project a one-off charge of a filtered scope that spent nothing else', async () => {
    // A fee charged on the 1st of each month. May's is before the read window,
    // so June's is the only day the scoped read returns.
    const scoped = [{ date: '2026-05-01', total: 900 }, { date: '2026-06-01', total: 900 }];
    const { read, reads } = reader(scoped, series('2026-04-01', 62, () => 100)); // through June 1
    const result = await computeForecast({ period: JUNE, filters: TEAM, cutoff: asDateString('2026-06-01') }, read);
    expect(reads).toEqual([
      { start: '2026-05-04', end: '2026-06-01', filtered: true },
      { start: '2026-05-19', end: '2026-06-01', filtered: false },
    ]);
    // The workspace has data for the days before the charge: the scope spent nothing on them.
    expect(projected(result.forecast)).toMatchObject({ actual: 900, dailyRate: 0, basisDays: 7, total: 900 });
  });

  it('looks further back for the newest day of the workspace when a filtered scope has had no sync for two weeks', async () => {
    // The team last spent on May 20. The workspace has data through June 5,
    // and nothing in the two weeks before the June 30 cutoff.
    const scoped = series('2026-05-01', 20, () => 50);
    const { read, reads } = reader(scoped, series('2026-04-01', 66, () => 100));
    const result = await computeForecast({ period: range('2026-05-01', '2026-05-31'), filters: TEAM, cutoff: asDateString('2026-06-30') }, read);
    expect(reads).toEqual([
      { start: '2026-04-03', end: '2026-05-31', filtered: true },
      { start: '2026-06-17', end: '2026-06-30', filtered: false },
      { start: '2026-04-03', end: '2026-06-16', filtered: false },
    ]);
    // May is over: its quiet last days are not days still to sync.
    expect(result).toEqual({ asOf: '2026-06-05', forecast: { status: 'complete', actual: 1000 } });
  });

  it('reports a period that ended before the cutoff as complete', async () => {
    const { read, reads } = reader(series('2026-04-01', 91, () => 100)); // through June 30
    const result = await computeForecast({ period: range('2026-05-01', '2026-05-31'), filters: {}, cutoff: asDateString('2026-06-30') }, read);
    // The period's own read stops at its end, so the newest day comes from a second read.
    expect(reads.map(r => r.end)).toEqual(['2026-05-31', '2026-06-30']);
    expect(result).toEqual({ asOf: '2026-06-30', forecast: { status: 'complete', actual: 3100 } });
  });

  it('forecasts a period the cutoff has not reached from the days before it', async () => {
    const { read, reads } = reader(series('2026-04-01', 60, () => 100)); // through May 30
    const result = await computeForecast({ period: JUNE, filters: {}, cutoff: asDateString('2026-05-30') }, read);
    expect(reads).toEqual([{ start: '2026-05-02', end: '2026-05-30', filtered: false }]);
    expect(projected(result.forecast)).toMatchObject({ actual: 0, elapsedDays: 0, total: 3000 });
  });

  it('has no forecast when nothing can be read, or the scope never spent', async () => {
    const empty = reader([]);
    expect(await computeForecast({ period: JUNE, filters: {}, cutoff: asDateString('2026-06-10') }, empty.read))
      .toEqual({ asOf: null, forecast: { status: 'no-data' } });

    const quiet = reader([], series('2026-04-01', 71, () => 100));
    expect(await computeForecast({ period: JUNE, filters: TEAM, cutoff: asDateString('2026-06-10') }, quiet.read))
      .toEqual({ asOf: '2026-06-10', forecast: { status: 'no-data' } });
  });

  it('reads nothing for a period or cutoff that is not a day range', async () => {
    const { read, reads } = reader(series('2026-06-01', 10, () => 100));
    const noData = { asOf: null, forecast: { status: 'no-data' } };
    expect(await computeForecast({ period: range('2026-06-30', '2026-06-01'), filters: {}, cutoff: asDateString('2026-06-10') }, read)).toEqual(noData);
    expect(await computeForecast({ period: range('2026-06-01', "'; DROP"), filters: {}, cutoff: asDateString('2026-06-10') }, read)).toEqual(noData);
    expect(await computeForecast({ period: JUNE, filters: {}, cutoff: asDateString('2026-13-45') }, read)).toEqual(noData);
    // A day no month has: Date reads June 31 as July 1.
    expect(await computeForecast({ period: range('2026-06-01', '2026-06-31'), filters: {}, cutoff: asDateString('2026-06-10') }, read)).toEqual(noData);
    expect(reads).toEqual([]);
  });
});
