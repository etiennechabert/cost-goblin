import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { budgetStanding, monthRange, shiftMonth } from '../budgets/standing.js';
import { computeBudgetStatuses } from '../budgets/status.js';
import { completeMonthsBefore, monthsHeldWhole, roundUpBudget, suggestBudgets, suggestedBudgetName } from '../budgets/suggest.js';
import { budgetsConfigToYaml } from '../config/budgets-serialize.js';
import { MAX_BUDGET_NAME_LENGTH, MAX_BUDGETS, validateBudgets } from '../config/budgets-validator.js';
import { loadBudgets } from '../config/loader.js';
import type { DailyTotalsReader } from '../forecast/compute-forecast.js';
import type { ForecastDay, PeriodForecast } from '../forecast/period-forecast.js';
import { QUERY_CANCELLED_MESSAGE } from '../query/cancellation.js';
import { asDateString, asDimensionId, asDollars, asTagValue } from '../types/branded.js';
import type { Budget } from '../types/budgets.js';

const DAY_MS = 86_400_000;

function budget(overrides: Partial<Budget> = {}): Budget {
  return { id: 'b1', name: 'Whole bill', monthlyAmount: asDollars(3000), filters: {}, ...overrides };
}

const TEAM = { [asDimensionId('tag_team')]: [asTagValue('payments')] };

describe('validateBudgets', () => {
  it('reads a budget for the whole bill and one for part of it', () => {
    const config = validateBudgets({
      budgets: [
        { id: 'b1', name: '  Whole bill ', monthlyAmount: 3000 },
        { id: 'b2', name: 'Payments', monthlyAmount: 450.5, filters: { tag_team: ['payments', 'checkout'], account: ['prod'] } },
      ],
    });
    expect(config.budgets).toEqual([
      { id: 'b1', name: 'Whole bill', monthlyAmount: 3000, filters: {} },
      { id: 'b2', name: 'Payments', monthlyAmount: 450.5, filters: { tag_team: ['payments', 'checkout'], account: ['prod'] } },
    ]);
  });

  it('renames a dimension id from before FOCUS, unless the workspace has one by that name', () => {
    const raw = { budgets: [{ id: 'b1', name: 'Team', monthlyAmount: 10, filters: { tag_user_team: ['a'] } }] };
    expect(Object.keys(validateBudgets(raw).budgets[0]?.filters ?? {})).toEqual(['tag_team']);
    expect(Object.keys(validateBudgets(raw, new Set(['tag_user_team'])).budgets[0]?.filters ?? {})).toEqual(['tag_user_team']);
  });

  it('drops a filter on the retired Provider dimension, unless the workspace has one by that name', () => {
    const raw = { budgets: [{ id: 'b1', name: 'AWS', monthlyAmount: 10, filters: { provider: ['aws-main'], account: ['prod'] } }] };
    expect(validateBudgets(raw).budgets[0]?.filters).toEqual({ account: ['prod'] });
    expect(Object.keys(validateBudgets(raw, new Set(['provider'])).budgets[0]?.filters ?? {})).toEqual(['provider', 'account']);
  });

  it('keeps a filter whose key is a property every object has, for the budget to report it as unknown', () => {
    // Assigned to a plain object, `__proto__` would set its prototype and the
    // budget would read as one for the whole bill.
    const filters: unknown = JSON.parse('{"__proto__": ["x"], "constructor": ["y"]}');
    const [read] = validateBudgets({ budgets: [{ id: 'a', name: 'A', monthlyAmount: 1, filters }] }).budgets;
    expect(Object.entries(read?.filters ?? {})).toEqual([['__proto__', ['x']], ['constructor', ['y']]]);
  });

  it.each([
    ['a document that is not an object', [], 'budgets must be an object'],
    ['no budgets list', {}, 'budgets.budgets must be an array'],
    ['a budget without an id', { budgets: [{ name: 'A', monthlyAmount: 1 }] }, 'budgets[0].id must be a string'],
    ['an empty id', { budgets: [{ id: '', name: 'A', monthlyAmount: 1 }] }, 'budgets[0].id must be a non-empty string'],
    ['a blank name', { budgets: [{ id: 'a', name: '   ', monthlyAmount: 1 }] }, 'budgets[0].name must be 1 to 80 characters'],
    ['a name that is too long', { budgets: [{ id: 'a', name: 'x'.repeat(81), monthlyAmount: 1 }] }, 'budgets[0].name must be 1 to 80 characters'],
    ['a name with a control character', { budgets: [{ id: 'a', name: 'A\nB', monthlyAmount: 1 }] }, 'budgets[0].name must be 1 to 80 characters'],
    ['an amount that is not a number', { budgets: [{ id: 'a', name: 'A', monthlyAmount: '100' }] }, 'budgets[0].monthlyAmount must be a number'],
    ['an amount of zero', { budgets: [{ id: 'a', name: 'A', monthlyAmount: 0 }] }, 'budgets[0].monthlyAmount must be a number above 0'],
    ['a negative amount', { budgets: [{ id: 'a', name: 'A', monthlyAmount: -5 }] }, 'budgets[0].monthlyAmount must be a number above 0'],
    ['an infinite amount', { budgets: [{ id: 'a', name: 'A', monthlyAmount: Number.POSITIVE_INFINITY }] }, 'budgets[0].monthlyAmount must be a number above 0'],
    ['filters that are a list', { budgets: [{ id: 'a', name: 'A', monthlyAmount: 1, filters: ['x'] }] }, 'budgets[0].filters must be an object'],
    ['a filter that is not a list', { budgets: [{ id: 'a', name: 'A', monthlyAmount: 1, filters: { service: 'EC2' } }] }, 'budgets[0].filters.service must be an array'],
    ['a filter with no value', { budgets: [{ id: 'a', name: 'A', monthlyAmount: 1, filters: { service: [] } }] }, 'budgets[0].filters.service must list at least one value'],
    ['a filter value that is not a string', { budgets: [{ id: 'a', name: 'A', monthlyAmount: 1, filters: { service: [5] } }] }, 'budgets[0].filters.service[0] must be a string'],
    ['a filter under the id a dimension had before a rename and the one it has now', { budgets: [{ id: 'a', name: 'A', monthlyAmount: 1, filters: { tag_user_team: ['x'], tag_team: ['y'] } }] }, 'budgets[0].filters names the dimension "tag_team" twice'],
    ['two budgets with one id', { budgets: [{ id: 'a', name: 'A', monthlyAmount: 1 }, { id: 'a', name: 'B', monthlyAmount: 2 }] }, 'budgets: two budgets share the id "a"'],
    ['more budgets than a workspace holds', { budgets: Array.from({ length: MAX_BUDGETS + 1 }, (_, i) => ({ id: String(i), name: 'A', monthlyAmount: 1 })) }, 'budgets.budgets holds more than 100 budgets'],
  ])('refuses %s', (_label, raw, message) => {
    expect(() => validateBudgets(raw)).toThrow(message);
  });
});

describe('budgets.yaml', () => {
  let dir: string;
  beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'cg-budgets-')); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it('round-trips, leaving the filters key out of a whole-bill budget', async () => {
    const config = { budgets: [budget(), budget({ id: 'b2', name: 'Payments', monthlyAmount: asDollars(450.5), filters: TEAM })] };
    const yaml = stringify(budgetsConfigToYaml(config));
    expect(parse(yaml)).toEqual({
      budgets: [
        { id: 'b1', name: 'Whole bill', monthlyAmount: 3000 },
        { id: 'b2', name: 'Payments', monthlyAmount: 450.5, filters: { tag_team: ['payments'] } },
      ],
    });
    const path = join(dir, 'budgets.yaml');
    await writeFile(path, yaml);
    expect(await loadBudgets(path)).toEqual(config);
  });

  it('writes back a filter whose key is a property every object has', async () => {
    // A save rewrites every budget, this one included. Assigned to a plain
    // object, `__proto__` would be lost on the way: alone, the budget is
    // written as one for the whole bill, and beside another filter the
    // filters are written as a list, which no longer loads.
    for (const keys of [['__proto__'], ['__proto__', 'service'], ['constructor']]) {
      const path = join(dir, `inherited-${keys.join('-')}.yaml`);
      await writeFile(path, stringify({ budgets: [{ id: 'a', name: 'A', monthlyAmount: 1, filters: new Map(keys.map(key => [key, ['x']])) }] }));
      const loaded = await loadBudgets(path);
      expect(Object.keys(loaded.budgets[0]?.filters ?? {})).toEqual(keys);
      await writeFile(path, stringify(budgetsConfigToYaml(loaded)));
      expect(await loadBudgets(path)).toEqual(loaded);
    }
  });

  it('has no budgets when the file is missing or empty', async () => {
    expect(await loadBudgets(join(dir, 'none.yaml'))).toEqual({ budgets: [] });
    const empty = join(dir, 'empty.yaml');
    await writeFile(empty, '');
    expect(await loadBudgets(empty)).toEqual({ budgets: [] });
  });

  it('rejects a file that exists but does not load, instead of reading it as no budgets', async () => {
    const invalid = join(dir, 'invalid.yaml');
    await writeFile(invalid, 'budgets:\n  - id: a\n    name: A\n    monthlyAmount: lots\n');
    await expect(loadBudgets(invalid)).rejects.toThrow('budgets[0].monthlyAmount must be a number');
    const notYaml = join(dir, 'not-yaml.yaml');
    await writeFile(notYaml, 'budgets: [unclosed');
    await expect(loadBudgets(notYaml)).rejects.toThrow();
    // A directory in the file's place: unreadable, not missing.
    await expect(loadBudgets(dir)).rejects.toThrow();
  });
});

describe('budgetStanding', () => {
  const projected = (actual: number, total: number, high: number): PeriodForecast => ({
    status: 'projected',
    actual: asDollars(actual),
    total: asDollars(total),
    low: asDollars(actual),
    high: asDollars(high),
    dailyRate: asDollars(0),
    lowRate: asDollars(0),
    highRate: asDollars(0),
    elapsedDays: 10,
    remainingDays: 20,
    basisDays: 7,
  });

  it.each([
    ['on-track', projected(400, 800, 950)],
    ['on-track', projected(400, 1000, 1000)], // landing exactly on the budget is within it
    ['at-risk', projected(400, 900, 1100)],
    ['over-forecast', projected(400, 1200, 1500)],
    ['over', projected(1001, 1800, 2000)],
    ['under', { status: 'complete', actual: asDollars(1000) }],
    ['over', { status: 'complete', actual: asDollars(1000.01) }],
    ['no-data', { status: 'no-data' }],
  ] as const)('is %s', (standing, forecast) => {
    expect(budgetStanding(1000, forecast)).toBe(standing);
  });
});

describe('monthRange and shiftMonth', () => {
  it('gives a month its first and last day', () => {
    expect(monthRange('2026-02')).toEqual({ start: '2026-02-01', end: '2026-02-28' });
    expect(monthRange('2028-02')).toEqual({ start: '2028-02-01', end: '2028-02-29' });
    expect(monthRange('2026-12')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
  });

  it('steps across a year boundary', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-06', -18)).toBe('2024-12');
    expect(shiftMonth('2026-06', 0)).toBe('2026-06');
  });

  it('is null for anything that is not a month', () => {
    for (const value of ['2026-13', '2026-00', '2026-2', '2026-02-01', 'next', '']) {
      expect(monthRange(value)).toBeNull();
      expect(shiftMonth(value, 1)).toBeNull();
    }
  });
});

describe('computeBudgetStatuses', () => {
  /** $100 a day for the workspace and $20 for the team, April 1 through June 10. */
  function reader(fail?: (filters: object) => Error | undefined) {
    const reads: { start: string; end: string; filtered: boolean }[] = [];
    const startMs = Date.parse('2026-04-01T00:00:00Z');
    const days = (total: number): ForecastDay[] =>
      Array.from({ length: 71 }, (_, i) => ({ date: new Date(startMs + i * DAY_MS).toISOString().slice(0, 10), total }));
    const read: DailyTotalsReader = (range, filters) => {
      const filtered = Object.keys(filters).length > 0;
      reads.push({ start: range.start, end: range.end, filtered });
      const error = fail?.(filters);
      if (error !== undefined) return Promise.reject(error);
      return Promise.resolve(days(filtered ? 20 : 100).filter(d => d.date >= range.start && d.date <= range.end));
    };
    return { read, reads };
  }
  const cutoff = asDateString('2026-06-10');

  it('forecasts each budget over its own spend and says where it stands', async () => {
    const { read } = reader();
    const budgets = [budget({ monthlyAmount: asDollars(2500) }), budget({ id: 'b2', name: 'Payments', monthlyAmount: asDollars(900), filters: TEAM })];
    const result = await computeBudgetStatuses({ budgets, month: '2026-06', cutoff }, read);
    expect(result.month).toBe('2026-06');
    expect(result.statuses.map(s => s.budget.id)).toEqual(['b1', 'b2']);
    // $1,000 so far and $100 a day for 20 more days: $3,000 against $2,500.
    expect(result.statuses[0]?.status).toMatchObject({ kind: 'forecast', asOf: '2026-06-10', standing: 'over-forecast', forecast: { actual: 1000, total: 3000 } });
    // $200 so far and $20 a day: $600 against $900.
    expect(result.statuses[1]?.status).toMatchObject({ kind: 'forecast', asOf: '2026-06-10', standing: 'on-track', forecast: { actual: 200, total: 600 } });
  });

  it('reads the unfiltered days once, however many filtered budgets ask for them', async () => {
    const { read, reads } = reader();
    const budgets = ['a', 'b', 'c'].map(id => budget({ id, filters: { [asDimensionId('tag_team')]: [asTagValue(id)] } }));
    await computeBudgetStatuses({ budgets, month: '2026-06', cutoff }, read);
    expect(reads.filter(r => r.filtered)).toHaveLength(3);
    expect(reads.filter(r => !r.filtered)).toHaveLength(1);
  });

  it('reports a past month as complete', async () => {
    const { read } = reader();
    const result = await computeBudgetStatuses({ budgets: [budget()], month: '2026-05', cutoff }, read);
    expect(result.statuses[0]?.status).toMatchObject({ kind: 'forecast', standing: 'over', forecast: { status: 'complete', actual: 3100 } });
  });

  it('keeps the other budgets when one cannot be read', async () => {
    const { read } = reader(filters => ('gone' in filters ? new Error('Unknown dimension: gone') : undefined));
    const budgets = [budget({ id: 'bad', filters: { [asDimensionId('gone')]: [asTagValue('x')] } }), budget({ id: 'ok' })];
    const result = await computeBudgetStatuses({ budgets, month: '2026-06', cutoff }, read);
    expect(result.statuses[0]?.status).toEqual({ kind: 'error', message: 'Unknown dimension: gone' });
    expect(result.statuses[1]?.status.kind).toBe('forecast');
  });

  it('asks again for a shared read that failed, so one failure is one budget\'s', async () => {
    // The unfiltered days fail once (the query engine restarting, say): the
    // budget that asked reports it, and the next one asks again.
    let failed = false;
    const { read, reads } = reader((filters) => {
      if (Object.keys(filters).length > 0 || failed) return undefined;
      failed = true;
      return new Error('The query engine stopped unexpectedly');
    });
    const budgets = ['a', 'b'].map(id => budget({ id, filters: { [asDimensionId('tag_team')]: [asTagValue(id)] } }));
    const result = await computeBudgetStatuses({ budgets, month: '2026-06', cutoff }, read);
    expect(result.statuses[0]?.status).toEqual({ kind: 'error', message: 'The query engine stopped unexpectedly' });
    expect(result.statuses[1]?.status.kind).toBe('forecast');
    expect(reads.filter(r => !r.filtered)).toHaveLength(2);
  });

  it('rejects as a whole when a read was cancelled', async () => {
    const { read } = reader(() => new Error(`Error invoking remote method 'query:daily-costs': Error: ${QUERY_CANCELLED_MESSAGE}`));
    await expect(computeBudgetStatuses({ budgets: [budget()], month: '2026-06', cutoff }, read)).rejects.toThrow(QUERY_CANCELLED_MESSAGE);
  });

  it('rejects a month that is not one, and answers nothing for no budgets', async () => {
    const { read, reads } = reader();
    await expect(computeBudgetStatuses({ budgets: [budget()], month: 'June', cutoff }, read)).rejects.toThrow('Not a month (YYYY-MM): June');
    expect(await computeBudgetStatuses({ budgets: [], month: '2026-06', cutoff }, read)).toEqual({ month: '2026-06', statuses: [] });
    expect(reads).toEqual([]);
  });
});

describe('budget suggestions', () => {
  const cost = (value: string, amount: number) => ({ value, label: value.toUpperCase(), cost: amount });

  it('reads the complete months before the newest day with data', () => {
    expect(completeMonthsBefore(asDateString('2026-12-05'))).toEqual(['2026-11', '2026-10', '2026-09']);
    // A month whose last day is readable is complete.
    expect(completeMonthsBefore(asDateString('2026-11-30'))).toEqual(['2026-11', '2026-10', '2026-09']);
    expect(completeMonthsBefore(asDateString('2026-11-29'))).toEqual(['2026-10', '2026-09', '2026-08']);
    expect(completeMonthsBefore(asDateString('2026-02-10'), 2)).toEqual(['2026-01', '2025-12']);
    expect(completeMonthsBefore(asDateString('not-a-day'))).toEqual([]);
  });

  it.each([
    [1357.4, 1400],
    [96.03, 97],
    [1000, 1000],
    [0.3, 0.3],
    [0.462, 0.47],
    [0.004, 0.01],
    [123_456, 130_000],
    [0, 0],
    [-5, 0],
    [Number.NaN, 0],
  ])('rounds %d up to %d', (amount, rounded) => {
    expect(roundUpBudget(amount)).toBe(rounded);
  });

  it('keeps the months the workspace holds from their first day to their last', () => {
    const months = ['2026-11', '2026-10', '2026-09'];
    expect(monthsHeldWhole(months, '2025-01-01', '2026-12-05')).toEqual(months);
    // Synced from September 16: September is half a month.
    expect(monthsHeldWhole(months, '2026-09-16', '2026-12-05')).toEqual(['2026-11', '2026-10']);
    // The last sync stopped on November 20.
    expect(monthsHeldWhole(months, '2026-09-01', '2026-11-20')).toEqual(['2026-10', '2026-09']);
    expect(monthsHeldWhole(months, '2026-11-02', '2026-11-30')).toEqual([]);
  });

  it('proposes the average month plus headroom for the costliest values', () => {
    const months = [
      [cost('ec2', 1000), cost('s3', 100), cost('', 50)],
      [cost('ec2', 1400), cost('s3', 80), cost('refunds', -20)],
      [cost('ec2', 1200), cost('lambda', 30)],
    ];
    expect(suggestBudgets(months)).toEqual([
      { value: 'ec2', label: 'EC2', averageMonth: 1200, monthlyAmount: 1400 },
      // 60 a month: 66 with the headroom.
      { value: 's3', label: 'S3', averageMonth: 60, monthlyAmount: 66 },
      { value: 'lambda', label: 'LAMBDA', averageMonth: 10, monthlyAmount: 11 },
    ]);
    expect(suggestBudgets(months, { limit: 1 }).map(s => s.value)).toEqual(['ec2']);
    expect(suggestBudgets(months, { headroom: 0 })[0]?.monthlyAmount).toBe(1200);
  });

  it('names a suggested budget after its value, in a form a save accepts', () => {
    expect(suggestedBudgetName('Payments', 'Team')).toBe('Payments');
    // A save refuses a name holding a control character, or nothing but
    // spaces, and one refused name fails every budget saved with it.
    expect(suggestedBudgetName('  data\tplatform\n ', 'Team')).toBe('data platform');
    expect(suggestedBudgetName('   ', '\u0007', 'Team')).toBe('Team');
    expect(suggestedBudgetName(`${'x'.repeat(MAX_BUDGET_NAME_LENGTH - 1)} yz`)).toBe('x'.repeat(MAX_BUDGET_NAME_LENGTH - 1));
    expect(suggestedBudgetName('', '   ')).toBe('Budget');
    for (const label of ['  data\tplatform\n ', '   ', 'x'.repeat(200)]) {
      const name = suggestedBudgetName(label);
      expect(validateBudgets({ budgets: [{ id: 'a', name, monthlyAmount: 1 }] }).budgets[0]?.name).toBe(name);
    }
  });

  it('averages over the months that hold spend, and proposes nothing without any', () => {
    // A workspace with one month of history: not a third of it.
    expect(suggestBudgets([[cost('ec2', 900)], [], []])).toEqual([{ value: 'ec2', label: 'EC2', averageMonth: 900, monthlyAmount: 990 }]);
    expect(suggestBudgets([[], [], []])).toEqual([]);
    expect(suggestBudgets([[cost('refunds', -20)]])).toEqual([]);
  });
});
