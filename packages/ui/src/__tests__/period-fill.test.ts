import { describe, expect, it } from 'vitest';
import { asDateString, asDollars } from '@costgoblin/core/browser';
import type { DailyCostsResult } from '@costgoblin/core/browser';
import { fillPeriodBuckets, fillPeriodDays, fillRangeBuckets } from '../lib/period-fill.js';

interface Row { readonly date: string; readonly cost: number }
const empty = (date: string): Row => ({ date, cost: 0 });

describe('fillPeriodBuckets', () => {
  it('adds the months with no row, current one included, in order', () => {
    const rows: Row[] = [{ date: '2026-08-01', cost: 5 }, { date: '2026-10-01', cost: 7 }];
    const filled = fillPeriodBuckets(rows, { start: '2026-07-01', end: '2026-10-31' }, 'monthly', empty);
    expect(filled).toEqual([
      { date: '2026-07-01', cost: 0 },
      { date: '2026-08-01', cost: 5 },
      { date: '2026-09-01', cost: 0 },
      { date: '2026-10-01', cost: 7 },
    ]);
  });

  it('fills ISO weeks keyed by their Monday, from a range that starts mid-week', () => {
    const filled = fillPeriodBuckets<Row>([], { start: '2026-10-07', end: '2026-10-21' }, 'weekly', empty);
    expect(filled.map(r => r.date)).toEqual(['2026-10-05', '2026-10-12', '2026-10-19']);
  });

  it('leaves Daily and Hourly rows exactly as they are', () => {
    const rows: Row[] = [{ date: '2026-10-02', cost: 1 }];
    expect(fillPeriodBuckets(rows, { start: '2026-10-01', end: '2026-10-05' }, 'daily', empty)).toEqual(rows);
    expect(fillPeriodBuckets(rows, { start: '2026-10-01', end: '2026-10-05' }, 'hourly', empty)).toEqual(rows);
  });
});

describe('fillRangeBuckets', () => {
  it('adds every day of the range with no row, across a month end, in order', () => {
    const rows: Row[] = [{ date: '2026-10-01', cost: 7 }, { date: '2026-09-29', cost: 5 }];
    expect(fillRangeBuckets(rows, { start: '2026-09-28', end: '2026-10-02' }, 'daily', empty)).toEqual([
      { date: '2026-09-28', cost: 0 },
      { date: '2026-09-29', cost: 5 },
      { date: '2026-09-30', cost: 0 },
      { date: '2026-10-01', cost: 7 },
      { date: '2026-10-02', cost: 0 },
    ]);
  });

  it('fills whole periods in Weekly and Monthly, and leaves Hourly rows as they are', () => {
    const range = { start: '2026-08-01', end: '2026-09-30' };
    expect(fillRangeBuckets<Row>([], range, 'monthly', empty).map(r => r.date)).toEqual(['2026-08-01', '2026-09-01']);
    expect(fillRangeBuckets<Row>([], { start: '2026-10-07', end: '2026-10-14' }, 'weekly', empty).map(r => r.date)).toEqual(['2026-10-05', '2026-10-12']);
    const rows: Row[] = [{ date: '2026-08-02 10:00', cost: 1 }];
    expect(fillRangeBuckets(rows, range, 'hourly', empty)).toEqual(rows);
  });

  it('adds nothing for a range that is no pair of days in order', () => {
    const rows: Row[] = [{ date: '2026-10-02', cost: 1 }];
    expect(fillRangeBuckets(rows, { start: '2026-10-05', end: '2026-10-01' }, 'daily', empty)).toEqual(rows);
    expect(fillRangeBuckets(rows, { start: 'soon', end: '2026-10-01' }, 'daily', empty)).toEqual(rows);
  });
});

describe('fillPeriodDays', () => {
  it('zero-fills the missing periods of a daily-costs result, and an absent result is all zeros', () => {
    const data: DailyCostsResult = {
      days: [{ date: asDateString('2026-09-01'), total: asDollars(9), breakdown: { a: asDollars(9) } }],
      groups: ['a'],
      totalCost: asDollars(9),
    };
    const range = { start: '2026-08-01', end: '2026-10-31' };
    expect(fillPeriodDays(data, range, 'monthly')).toEqual([
      { date: '2026-08-01', total: 0, breakdown: {} },
      { date: '2026-09-01', total: 9, breakdown: { a: 9 } },
      { date: '2026-10-01', total: 0, breakdown: {} },
    ]);
    expect(fillPeriodDays(null, range, 'monthly').map(d => d.date)).toEqual(['2026-08-01', '2026-09-01', '2026-10-01']);
    expect(fillPeriodDays(null, range, 'daily')).toEqual([]);
  });
});
