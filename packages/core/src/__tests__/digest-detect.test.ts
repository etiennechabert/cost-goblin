import { describe, expect, it } from 'vitest';
import {
  buildDigest,
  comparablePrevious,
  digestHistory,
  digestNotificationText,
  digestWindow,
  findMovers,
  findUnusualSpend,
  indexDigestScan,
  sameDayMonthsBefore,
  unannouncedIncreases,
  unusualSpendKey,
} from '../digest/index.js';
import type { DigestScanRow } from '../digest/index.js';
import { addDays, daysOf } from '../digest/days.js';
import { medianAbsoluteDeviation } from '../baseline/stats.js';
import { asDateString, asDimensionId } from '../types/branded.js';
import type { DigestDimension } from '../types/digest.js';

const SERVICE: DigestDimension = { id: asDimensionId('service'), label: 'Service' };
const ACCOUNT: DigestDimension = { id: asDimensionId('account'), label: 'Account' };

// 2026-11-30 is a Monday: the week of the digest under test.
const WEEK = { start: asDateString('2026-11-30'), end: asDateString('2026-12-06') };
const SCAN_START = asDateString('2026-09-28');
const SCAN = { start: SCAN_START, end: WEEK.end };

type CostOf = (day: string, index: number) => number;

/** One dimension value's rows over the scan, plus nothing else. */
function entityRows(dimension: DigestDimension, entity: string, costOf: CostOf, range = SCAN): DigestScanRow[] {
  return daysOf(range)
    .map((date, i) => ({ dimension: dimension.id, entity, date, cost: costOf(date, i) }))
    .filter((row) => row.cost !== 0);
}

/** A workspace total for every day of the range: the days that have data. */
function totalRows(costOf: CostOf, range = SCAN): DigestScanRow[] {
  return daysOf(range).map((date, i) => ({ dimension: null, entity: '', date, cost: costOf(date, i) }));
}

function unusual(rows: DigestScanRow[], dimensions: readonly DigestDimension[] = [SERVICE]) {
  return findUnusualSpend({ index: indexDigestScan(rows), dimensions, judge: WEEK, scanStart: SCAN_START });
}

const isWeekend = (day: string): boolean => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());

describe('digest day math', () => {
  it('pulls the same day of an earlier month back to a shorter month', () => {
    expect(sameDayMonthsBefore('2026-03-31', 1)).toBe('2026-02-28');
    expect(sameDayMonthsBefore('2026-01-15', 2)).toBe('2025-11-15');
  });

  it('reads the spread of a series from its median', () => {
    expect(medianAbsoluteDeviation([])).toBe(0);
    expect(medianAbsoluteDeviation([1, 2, 3, 4, 100])).toBe(1);
  });
});

describe('digestWindow', () => {
  it('cuts ISO weeks and reads nine weeks before them', () => {
    const w = digestWindow('weekly', asDateString('2026-12-03'), asDateString('2026-12-04'));
    expect(w.period).toEqual({ start: '2026-11-30', end: '2026-12-06', label: 'W49 2026' });
    expect(w.previousPeriod).toEqual({ start: '2026-11-23', end: '2026-11-29' });
    expect(w.scan).toEqual({ start: '2026-09-28', end: '2026-12-04' });
    // The newest week closes the strip: nothing after it has data.
    expect(w.history).toEqual({ start: '2026-09-14', end: '2026-12-04' });
  });

  it('keeps later periods in the strip when browsing back', () => {
    const w = digestWindow('monthly', asDateString('2026-06-10'), asDateString('2026-12-04'));
    expect(w.period).toEqual({ start: '2026-06-01', end: '2026-06-30', label: 'Jun 2026' });
    expect(w.scan).toEqual({ start: '2026-03-30', end: '2026-06-30' });
    expect(w.history).toEqual({ start: '2025-10-01', end: '2026-09-30' });
  });

  it('reads nothing for a period that starts after the newest settled day', () => {
    expect(digestWindow('weekly', asDateString('2026-12-10'), asDateString('2026-12-04')).scan).toBeNull();
  });

  it('compares a running period with as many days of the previous one', () => {
    const week = digestWindow('weekly', asDateString('2026-12-03'), asDateString('2026-12-02'));
    expect(comparablePrevious(week, asDateString('2026-12-02'))).toEqual({ start: '2026-11-23', end: '2026-11-25' });
    expect(comparablePrevious(week, asDateString('2026-12-06'))).toEqual(week.previousPeriod);
    // The 30th of March has no counterpart in February.
    const march = digestWindow('monthly', asDateString('2026-03-30'), asDateString('2026-03-30'));
    expect(comparablePrevious(march, asDateString('2026-03-30'))).toEqual({ start: '2026-02-01', end: '2026-02-28' });
  });
});

describe('digestHistory', () => {
  // $100 a day from Monday November 16 (W47) through Thursday December 3,
  // the newest day with data, in W49.
  const days = daysOf({ start: asDateString('2026-11-16'), end: asDateString('2026-12-03') }).map((date) => ({ date, total: 100 }));
  const range = { start: asDateString('2026-11-09'), end: asDateString('2026-12-03') };

  it('sums each period from the first with data, and forecasts the one still running', () => {
    const history = digestHistory({ days, range, granularity: 'weekly', newestDay: asDateString('2026-12-03') });
    expect(history).toEqual([
      { start: '2026-11-16', end: '2026-11-22', label: 'W47 2026', total: 700, forecast: null },
      { start: '2026-11-23', end: '2026-11-29', label: 'W48 2026', total: 700, forecast: null },
      // Four days in, three left at the week's run rate.
      { start: '2026-11-30', end: '2026-12-06', label: 'W49 2026', total: 400, forecast: 700 },
    ]);
  });

  it('forecasts a month from the days before it when it has just started', () => {
    const history = digestHistory({ days, range, granularity: 'monthly', newestDay: asDateString('2026-12-03') });
    expect(history.map((p) => [p.label, p.total, p.forecast])).toEqual([
      ['Nov 2026', 1500, null],
      ['Dec 2026', 300, 3100],
    ]);
  });

  it('forecasts from the newest day with data, not from a newer settled day that has none', () => {
    // Settled through Saturday, data through Thursday: Friday and Saturday
    // are not days without spend, and the week has three days left.
    const history = digestHistory({ days, range, granularity: 'weekly', newestDay: asDateString('2026-12-05') });
    expect(history.at(-1)).toMatchObject({ label: 'W49 2026', total: 400, forecast: 700 });
  });

  it('keeps a period without data after the first as zero, and has nothing to show without data', () => {
    const gap = days.filter((d) => d.date < '2026-11-23' || d.date > '2026-11-29');
    expect(digestHistory({ days: gap, range, granularity: 'weekly', newestDay: asDateString('2026-12-03') }).map((p) => p.total)).toEqual([700, 0, 400]);
    expect(digestHistory({ days: [], range, granularity: 'weekly', newestDay: null })).toEqual([]);
    // No newest day, no forecast.
    expect(digestHistory({ days, range, granularity: 'weekly', newestDay: null }).at(-1)?.forecast).toBeNull();
  });
});

describe('findUnusualSpend', () => {
  it('flags one day far above the same weekday and the week before', () => {
    const rows = [
      ...totalRows(() => 2000),
      ...entityRows(SERVICE, 'EC2', (day) => (day === '2026-12-03' ? 900 : 300)),
    ];
    const [found, ...rest] = unusual(rows);
    expect(rest).toEqual([]);
    expect(found).toMatchObject({ dimension: SERVICE, entity: 'EC2', start: '2026-12-03', end: '2026-12-03', actual: 900, expected: 300, excess: 600 });
    expect(found?.series.at(0)?.date).toBe('2026-11-12');
    expect(found?.series.at(-1)).toEqual({ date: '2026-12-06', cost: 300 });
  });

  it('leaves a weekly rhythm alone', () => {
    const rows = [
      ...totalRows(() => 2000),
      ...entityRows(SERVICE, 'Batch', (day) => (isWeekend(day) ? 50 : 800)),
    ];
    expect(unusual(rows)).toEqual([]);
  });

  it('leaves a charge that comes back every month alone', () => {
    const rows = [
      ...totalRows(() => 2000),
      ...entityRows(SERVICE, 'Support', (day) => (day.endsWith('-01') ? 1500 : 0)),
    ];
    expect(unusual(rows)).toEqual([]);
  });

  it('still flags a spike on a value that costs as much every other day', () => {
    // The same day a month earlier cost the usual $1000: that is no
    // recurring charge.
    const rows = [
      ...totalRows(() => 5000),
      ...entityRows(SERVICE, 'EC2', (day) => (day === '2026-12-01' ? 1900 : 1000)),
    ];
    expect(unusual(rows)).toMatchObject([{ start: '2026-12-01', excess: 900 }]);
  });

  it('reports a move to a new level as one run that ends once the level is usual', () => {
    const rows = [
      ...totalRows(() => 2000),
      ...entityRows(SERVICE, 'Bedrock', (day) => (day >= '2026-11-30' ? 400 : 0)),
    ];
    // From the fifth day, most of the week before is at the new level.
    expect(unusual(rows)).toMatchObject([{ start: '2026-11-30', end: '2026-12-03', actual: 1600, expected: 0, excess: 1600 }]);
  });

  it('names a run by its first day when the days asked for start inside it', () => {
    const rows = [
      ...totalRows(() => 2000),
      ...entityRows(SERVICE, 'Bedrock', (day) => (day >= '2026-11-28' ? 400 : 0)),
    ];
    // Judged from the week alone, the run is cut at its Monday.
    expect(unusual(rows)).toMatchObject([{ start: '2026-11-30', end: '2026-12-01' }]);
    const index = indexDigestScan(rows);
    const judge = { start: asDateString('2026-11-16'), end: WEEK.end };
    const since = (day: string) => findUnusualSpend({ index, dimensions: [SERVICE], judge, since: asDateString(day), scanStart: SCAN_START });
    // Judged from earlier, and kept for reaching into the week, it is whole.
    expect(since('2026-11-30')).toMatchObject([{ start: '2026-11-28', end: '2026-12-01', excess: 1600 }]);
    // A run over before the days asked for is left out.
    expect(since('2026-12-02')).toEqual([]);
  });

  it('reports a drop with a negative excess', () => {
    const rows = [
      ...totalRows(() => 2000),
      ...entityRows(SERVICE, 'NAT', (day) => (day === '2026-12-02' ? 0 : 500)),
    ];
    expect(unusual(rows)).toMatchObject([{ start: '2026-12-02', actual: 0, expected: 500, excess: -500 }]);
  });

  it('ignores a change below a share of a typical day', () => {
    // 1% of a $100k day is $1000: a $600 jump is noise at that scale.
    const rows = [
      ...totalRows(() => 100_000),
      ...entityRows(SERVICE, 'EC2', (day) => (day === '2026-12-03' ? 900 : 300)),
    ];
    expect(unusual(rows)).toEqual([]);
  });

  it('ignores a wobble within the spread of a noisy value', () => {
    const rows = [
      ...totalRows(() => 2000),
      ...entityRows(SERVICE, 'Spot', (_day, i) => (i % 2 === 0 ? 200 : 600)),
    ];
    expect(unusual(rows)).toEqual([]);
  });

  it('neither judges nor reads days that were never synced', () => {
    // Data starts three weeks before the week: three earlier Thursdays are
    // not enough to call a fourth unusual.
    const recent = { start: asDateString('2026-11-09'), end: WEEK.end };
    const rows = [
      ...totalRows(() => 2000, recent),
      ...entityRows(SERVICE, 'EC2', (day) => (day === '2026-12-03' ? 900 : 300), recent),
    ];
    expect(unusual(rows)).toEqual([]);
    // A gap in the week itself is not a drop to $0.
    const gap = totalRows(() => 2000).filter((r) => r.date !== '2026-12-02');
    expect(unusual([...gap, ...entityRows(SERVICE, 'EC2', (day) => (day === '2026-12-02' ? 0 : 300))])).toEqual([]);
  });

  it('ranks every dimension together, largest first', () => {
    const rows = [
      ...totalRows(() => 2000),
      ...entityRows(SERVICE, 'EC2', (day) => (day === '2026-12-03' ? 900 : 300)),
      ...entityRows(ACCOUNT, 'prod', (day) => (day === '2026-12-03' ? 1700 : 1000)),
      ...entityRows(ACCOUNT, 'dev', () => 100),
    ];
    expect(unusual(rows, [SERVICE, ACCOUNT]).map((f) => `${f.dimension.label} ${f.entity} ${String(f.excess)}`)).toEqual([
      'Account prod 700',
      'Service EC2 600',
    ]);
  });
});

describe('findMovers', () => {
  const current = WEEK;
  const previous = { start: asDateString('2026-11-23'), end: asDateString('2026-11-29') };

  function movers(rows: DigestScanRow[]) {
    return findMovers({ index: indexDigestScan(rows), dimensions: [SERVICE], current, previous });
  }

  it('lists increases, decreases, new and gone spend by size', () => {
    const rows = [
      ...totalRows(() => 2000),
      ...entityRows(SERVICE, 'EC2', (day) => (day >= current.start ? 600 : 400)),
      ...entityRows(SERVICE, 'RDS', (day) => (day >= current.start ? 200 : 300)),
      ...entityRows(SERVICE, 'Bedrock', (day) => (day >= current.start ? 50 : 0)),
      ...entityRows(SERVICE, 'Old', (day) => (day >= current.start ? 0 : 500)),
      ...entityRows(SERVICE, 'Steady', () => 900),
    ];
    expect(movers(rows).map((m) => [m.entity, m.kind, m.delta, Math.round(m.percentChange)])).toEqual([
      ['Old', 'gone', -3500, -100],
      ['EC2', 'increase', 1400, 50],
      ['RDS', 'decrease', -700, -33],
      ['Bedrock', 'new', 350, 100],
    ]);
  });

  it('drops a move that is small beside the period or beside the value itself', () => {
    const rows = [
      ...totalRows(() => 2000),
      // 1% of the $14k week is $140.
      ...entityRows(SERVICE, 'Tiny', (day) => (day >= current.start ? 30 : 15)),
      // +$700 on $70k: a 1% drift.
      ...entityRows(SERVICE, 'Huge', (day) => (day >= current.start ? 10_100 : 10_000)),
    ];
    expect(movers(rows)).toEqual([]);
  });
});

describe('buildDigest', () => {
  const window = digestWindow('weekly', asDateString('2026-12-03'), asDateString('2026-12-06'));
  const base = { window, dimensions: [SERVICE], history: [], newestDay: asDateString('2026-12-06'), oldestDay: asDateString('2026-09-28') };

  it('assembles totals, the compared days and both lists', () => {
    const rows = [
      ...totalRows((day) => (day === '2026-12-03' ? 2600 : 2000)),
      ...entityRows(SERVICE, 'EC2', (day) => (day === '2026-12-03' ? 900 : 300)),
      ...entityRows(SERVICE, 'RDS', () => 1700),
      // One account holds everything: it would only repeat the total.
      ...entityRows(ACCOUNT, 'main', (day) => (day === '2026-12-03' ? 2600 : 2000)),
    ];
    const digest = buildDigest({ ...base, dimensions: [SERVICE, ACCOUNT], rows });
    expect(digest.dimensions).toEqual([SERVICE]);
    expect(digest).toMatchObject({
      granularity: 'weekly',
      period: { start: '2026-11-30', end: '2026-12-06', label: 'W49 2026' },
      comparedThrough: '2026-12-06',
      previous: { start: '2026-11-23', end: '2026-11-29' },
      total: 14_600,
      previousTotal: 14_000,
      thresholds: { unusual: 20, mover: 146 },
    });
    expect(digest.unusual).toMatchObject([{ entity: 'EC2', excess: 600 }]);
    expect(digest.movers).toMatchObject([{ entity: 'EC2', kind: 'increase', delta: 600 }]);
  });

  it('counts a running period through its newest day with data', () => {
    // Synced through Wednesday only, whatever the freshness cutoff says.
    const synced = { start: SCAN_START, end: asDateString('2026-12-02') };
    const digest = buildDigest({ ...base, rows: totalRows(() => 1000, synced) });
    expect(digest).toMatchObject({
      comparedThrough: '2026-12-02',
      previous: { start: '2026-11-23', end: '2026-11-25' },
      total: 3000,
      previousTotal: 3000,
    });
  });

  it('compares with nothing when the data does not reach the previous period', () => {
    const recent = { start: asDateString('2026-11-25'), end: WEEK.end };
    const digest = buildDigest({ ...base, rows: [...totalRows(() => 1000, recent), ...entityRows(SERVICE, 'EC2', () => 500, recent)] });
    expect(digest).toMatchObject({ comparedThrough: '2026-12-06', previous: null, previousTotal: null, movers: [] });
    // Nor when it reaches past it and holds no day of it: a stretch that was
    // never synced is not a week at $0 that everything is new against.
    const inPrevious = (day: string): boolean => day >= '2026-11-23' && day <= '2026-11-29';
    const gap = [...totalRows(() => 1000), ...entityRows(SERVICE, 'EC2', () => 500)].filter((r) => !inPrevious(r.date));
    expect(buildDigest({ ...base, rows: gap })).toMatchObject({ total: 7000, previous: null, previousTotal: null, movers: [] });
  });

  it('is empty for a period with no data', () => {
    const digest = buildDigest({ ...base, rows: totalRows(() => 1000, { start: SCAN_START, end: asDateString('2026-11-29') }) });
    expect(digest).toMatchObject({ comparedThrough: null, previous: null, total: 0, previousTotal: null, unusual: [], movers: [] });
  });
});

describe('digest notifications', () => {
  const rows = [
    ...totalRows(() => 2000),
    ...entityRows(SERVICE, 'EC2', (day) => (day === '2026-12-03' ? 900 : 300)),
    ...entityRows(SERVICE, 'NAT', (day) => (day === '2026-12-02' ? 0 : 500)),
    ...entityRows(ACCOUNT, '', (day) => (day >= '2026-12-04' ? 2400 : 1000)),
  ];
  const findings = unusual(rows, [SERVICE, ACCOUNT]);

  it('announces increases once, keyed by where and when they start', () => {
    const fresh = unannouncedIncreases(findings, new Set());
    expect(fresh.map((f) => f.entity)).toEqual(['', 'EC2']);
    const [first] = fresh;
    expect(first === undefined ? '' : unusualSpendKey(first)).toBe('account\u0000\u00002026-12-04');
    expect(unannouncedIncreases(findings, new Set(fresh.map(unusualSpendKey)))).toEqual([]);
  });

  it('names the largest finding and how many days are affected', () => {
    expect(digestNotificationText(unannouncedIncreases(findings, new Set()))).toEqual({
      title: 'Unusual spend on 4 days',
      body: 'Account (none): $7,200 on Fri, Dec 4 to Sun, Dec 6, usually about $3,000. More in the Digest.',
    });
    // One run of three days is three days, whichever day it starts on.
    expect(digestNotificationText(findings.filter((f) => f.entity === ''))?.title).toBe('Unusual spend on 3 days');
    const ec2 = findings.filter((f) => f.entity === 'EC2');
    expect(digestNotificationText(ec2)).toEqual({
      title: 'Unusual spend on Thu, Dec 3',
      body: 'Service EC2: $900 on Thu, Dec 3, usually about $300.',
    });
    // In the workspace's currency, and under no sign where it mixes them.
    expect(digestNotificationText(ec2, { kind: 'single', code: 'EUR' })?.body).toBe('Service EC2: €900 on Thu, Dec 3, usually about €300.');
    expect(digestNotificationText(ec2, { kind: 'mixed', codes: ['EUR', 'USD'], providers: [] })?.body).toBe('Service EC2: 900 on Thu, Dec 3, usually about 300.');
    expect(digestNotificationText([])).toBeNull();
  });
});

describe('addDays', () => {
  it('rejects a value that is not a day', () => {
    expect(() => addDays('yesterday', 1)).toThrow('Invalid date: yesterday');
  });
});
