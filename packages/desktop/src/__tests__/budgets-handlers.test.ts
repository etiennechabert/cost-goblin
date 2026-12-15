import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { registerBudgetsHandlers } from '@costgoblin/plugins/budgets/main';
import { registerQueryHandlers } from '../main/handlers/query.js';
import { registerForecastHandlers } from '@costgoblin/plugins/forecast/main';
import { at, createHarness, FEBRUARY_READABLE_NOW_MS, list, num, queryStatements, str, type Harness, type HarnessOptions } from './helpers/ipc-harness.js';

/** The budgets channels end to end: budgets.yaml in the workspace's config
 *  dir, and each budget's month forecast from the synthetic tree through a
 *  real (in-process) DuckDB. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);

const EC2 = 'Amazon Elastic Compute Cloud';
const MID_FEBRUARY_NOW_MS = Date.parse('2026-02-16T12:00:00Z'); // lag 2: data through February 14

const harnesses: Harness[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
});

async function budgetsApp(options: HarnessOptions = { data: 'none' }): Promise<Harness> {
  const h = await createHarness(options);
  registerQueryHandlers(h.app);
  registerForecastHandlers(h.app);
  registerBudgetsHandlers(h.app);
  harnesses.push(h);
  return h;
}

const budgetsFile = (h: Harness): string => join(h.ws.configDir, 'budgets.yaml');

const WHOLE_BILL = { id: 'b1', name: 'Whole bill', monthlyAmount: 1_000_000, filters: {} };
const COMPUTE = { id: 'b2', name: 'Compute', monthlyAmount: 0.01, filters: { service: [EC2] } };

describe('budgets:get and budgets:save', () => {
  it('has no budgets, and writes no file, until one is saved', async () => {
    const h = await budgetsApp();
    expect(await h.ipc.invoke('budgets:get')).toEqual({ budgets: [] });
    expect(await readdir(h.ws.configDir)).not.toContain('budgets.yaml');
  });

  it('saves budgets to budgets.yaml beside the other config files and reads them back', async () => {
    const h = await budgetsApp();
    await h.ipc.invoke('budgets:save', { budgets: [WHOLE_BILL, COMPUTE] });
    expect(parse(await readFile(budgetsFile(h), 'utf-8'))).toEqual({
      budgets: [
        { id: 'b1', name: 'Whole bill', monthlyAmount: 1_000_000 },
        { id: 'b2', name: 'Compute', monthlyAmount: 0.01, filters: { service: [EC2] } },
      ],
    });
    expect(await h.ipc.invoke('budgets:get')).toEqual({ budgets: [WHOLE_BILL, COMPUTE] });
    // Written through a temp file that is renamed over budgets.yaml.
    expect((await readdir(h.ws.configDir)).filter(f => f.endsWith('.tmp'))).toEqual([]);
  });

  it('refuses a budget that does not validate, or that filters on a dimension the workspace lacks', async () => {
    const h = await budgetsApp();
    await expect(h.ipc.invoke('budgets:save', { budgets: [{ ...WHOLE_BILL, monthlyAmount: 0 }] }))
      .rejects.toThrow('budgets[0].monthlyAmount must be a number above 0');
    await expect(h.ipc.invoke('budgets:save', { budgets: [{ ...COMPUTE, filters: { tag_nope: ['x'] } }] }))
      .rejects.toThrow("Budget 'Compute' filters on unknown dimension 'tag_nope'");
    await expect(h.ipc.invoke('budgets:save', 'budgets')).rejects.toThrow('budgets must be an object');
    expect(await readdir(h.ws.configDir)).not.toContain('budgets.yaml');
  });

  it('saves the list while a stored budget filters on a dimension that was removed since', async () => {
    const h = await budgetsApp();
    // Two budgets saved before tag_gone was removed from the workspace.
    await writeFile(budgetsFile(h), 'budgets:\n  - id: g1\n    name: Gone one\n    monthlyAmount: 10\n    filters:\n      tag_gone: [x]\n  - id: g2\n    name: Gone two\n    monthlyAmount: 20\n    filters:\n      tag_gone: [y]\n');
    const one = { id: 'g1', name: 'Gone one', monthlyAmount: 10, filters: { tag_gone: ['x'] } };
    const two = { id: 'g2', name: 'Gone two', monthlyAmount: 20, filters: { tag_gone: ['y'] } };
    // Fixing one, adding another and deleting one each save beside a budget
    // that still names the removed dimension.
    await h.ipc.invoke('budgets:save', { budgets: [{ ...one, filters: {} }, two, WHOLE_BILL] });
    await h.ipc.invoke('budgets:save', { budgets: [two] });
    expect(await h.ipc.invoke('budgets:get')).toEqual({ budgets: [two] });
    // No save adds such a filter: not to another budget, not as another dimension.
    await expect(h.ipc.invoke('budgets:save', { budgets: [two, { ...WHOLE_BILL, filters: { tag_gone: ['x'] } }] }))
      .rejects.toThrow("Budget 'Whole bill' filters on unknown dimension 'tag_gone'");
    await expect(h.ipc.invoke('budgets:save', { budgets: [{ ...two, filters: { tag_gone: ['y'], tag_nope: ['z'] } }] }))
      .rejects.toThrow("Budget 'Gone two' filters on unknown dimension 'tag_nope'");
  });

  it('reports a budgets.yaml that does not load, and does not write over it', async () => {
    const h = await budgetsApp();
    const broken = 'budgets:\n  - id: b1\n    name: Whole bill\n    monthlyAmount: lots\n';
    await writeFile(budgetsFile(h), broken);
    await expect(h.ipc.invoke('budgets:get')).rejects.toThrow('budgets[0].monthlyAmount must be a number');
    await expect(h.ipc.invoke('budgets:status', { month: '2026-02' })).rejects.toThrow('budgets[0].monthlyAmount must be a number');
    await expect(h.ipc.invoke('budgets:save', { budgets: [WHOLE_BILL] })).rejects.toThrow('budgets[0].monthlyAmount must be a number');
    expect(await readFile(budgetsFile(h), 'utf-8')).toBe(broken);
  });
});

describe('budgets:status', () => {
  const forecastOf = async (h: Harness, filters: Record<string, string[]>): Promise<unknown> =>
    h.ipc.invoke('query:forecast', { dateRange: { start: '2026-02-01', end: '2026-02-28' }, filters });

  it("gives each budget the forecast of its own scope and where it stands", async () => {
    const h = await budgetsApp({ data: 'synthetic', now: () => MID_FEBRUARY_NOW_MS });
    await h.ipc.invoke('budgets:save', { budgets: [WHOLE_BILL, COMPUTE] });
    const result = await h.ipc.invoke('budgets:status', { month: '2026-02', origin: 'view:budgets' });
    expect(at(result, 'month')).toBe('2026-02');
    const [whole, compute] = list(at(result, 'statuses'));
    expect(at(whole, 'budget')).toEqual(WHOLE_BILL);
    expect(at(whole, 'status')).toMatchObject({ kind: 'forecast', asOf: '2026-02-14', standing: 'on-track', forecast: { status: 'projected', elapsedDays: 14, remainingDays: 14 } });
    expect(at(at(whole, 'status'), 'forecast')).toEqual(at(await forecastOf(h, {}), 'forecast'));
    expect(at(compute, 'status')).toMatchObject({ kind: 'forecast', asOf: '2026-02-14', standing: 'over' });
    expect(at(at(compute, 'status'), 'forecast')).toEqual(at(await forecastOf(h, { service: [EC2] }), 'forecast'));
    expect(num(at(at(at(compute, 'status'), 'forecast'), 'actual'))).toBeLessThan(num(at(at(at(whole, 'status'), 'forecast'), 'actual')));
  });

  it('reports a month that is over as its actual total', async () => {
    const h = await budgetsApp({ data: 'synthetic', now: () => FEBRUARY_READABLE_NOW_MS });
    await h.ipc.invoke('budgets:save', { budgets: [WHOLE_BILL] });
    const status = at(list(at(await h.ipc.invoke('budgets:status', { month: '2026-02' }), 'statuses'))[0], 'status');
    expect(status).toMatchObject({ kind: 'forecast', standing: 'under', forecast: { status: 'complete' } });
  });

  it('reports a budget whose dimension is gone as that budget\'s error, and still answers the others', async () => {
    const h = await budgetsApp({ data: 'synthetic', now: () => MID_FEBRUARY_NOW_MS });
    // Written by hand: a save would refuse to add the unknown dimension.
    await writeFile(budgetsFile(h), 'budgets:\n  - id: gone\n    name: Gone\n    monthlyAmount: 10\n    filters:\n      tag_nope: [x]\n  - id: b1\n    name: Whole bill\n    monthlyAmount: 1000000\n');
    const [gone, whole] = list(at(await h.ipc.invoke('budgets:status', { month: '2026-02' }), 'statuses'));
    expect(at(at(gone, 'status'), 'kind')).toBe('error');
    expect(str(at(at(gone, 'status'), 'message'))).toContain('tag_nope');
    expect(at(at(whole, 'status'), 'kind')).toBe('forecast');
  });

  it('runs no query without budgets, and rejects a request that names no month', async () => {
    const h = await budgetsApp({ data: 'synthetic', now: () => MID_FEBRUARY_NOW_MS });
    const before = queryStatements(h.db).length;
    expect(await h.ipc.invoke('budgets:status', { month: '2026-02' })).toEqual({ month: '2026-02', statuses: [] });
    await h.ipc.invoke('budgets:save', { budgets: [WHOLE_BILL] });
    for (const payload of [undefined, '2026-02', { month: 202602 }]) {
      await expect(h.ipc.invoke('budgets:status', payload)).rejects.toThrow('budgets:status needs a month (YYYY-MM)');
    }
    await expect(h.ipc.invoke('budgets:status', { month: "2026-02' OR 1=1" })).rejects.toThrow('Not a month (YYYY-MM)');
    expect(queryStatements(h.db)).toHaveLength(before);
  });
});
