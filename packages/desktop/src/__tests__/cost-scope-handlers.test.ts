import { readFile, rm, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { DEFAULT_COST_SCOPE } from '@costgoblin/core';
import { registerCostScopeHandlers } from '../main/handlers/cost-scope.js';
import { resetElectronFakes, shell } from './helpers/electron-fake.js';
import { at, configYaml, createHarness, FEBRUARY_READABLE_NOW_MS, FIXTURE_GCP_PROVIDER, gcpProviderYaml, list, num, queryStatements, type Harness, type HarnessOptions } from './helpers/ipc-harness.js';

/** The Cost Scope editor's IPC surface: seeding a missing config, validated
 *  saves (including the dangling-dimension guard), and the live preview —
 *  per-rule and combined exclusions, daily split and sample rows — computed
 *  by a real DuckDB over a copy of the synthetic tree. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);

const harnesses: Harness[] = [];

beforeEach(() => {
  resetElectronFakes();
});

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
});

async function scopeApp(options: HarnessOptions = { data: 'synthetic' }): Promise<Harness> {
  const h = await createHarness(options);
  registerCostScopeHandlers(h.app);
  harnesses.push(h);
  return h;
}

const FEBRUARY = { start: '2026-02-01', end: '2026-02-28' };

function scope(rules: readonly Record<string, unknown>[]): Record<string, unknown> {
  return { costMetric: 'billed', rules };
}

const EXCLUDE_EC2 = {
  id: 'no-ec2', name: 'No EC2', enabled: true, builtIn: false,
  conditions: [{ dimensionId: 'service', values: ['Amazon Elastic Compute Cloud'] }],
};

/** EXCLUDE_EC2 with a second condition just added in the editor: no values
 *  typed yet, Missing values unticked. */
const EXCLUDE_EC2_DRAFT = {
  ...EXCLUDE_EC2,
  conditions: [...EXCLUDE_EC2.conditions, { dimensionId: 'region', values: [] }],
};

describe('cost-scope:get-config', () => {
  it('serves the loaded scope', async () => {
    const h = await scopeApp({ data: 'none' });
    expect(await h.ipc.invoke('cost-scope:get-config')).toBe(await h.app.getCostScope());
  });

  it('seeds the default scope when the file is missing', async () => {
    const h = await scopeApp({ data: 'none' });
    await rm(h.ws.costScopePath);
    expect(await h.ipc.invoke('cost-scope:get-config')).toEqual(DEFAULT_COST_SCOPE);
    expect(at(parse(await readFile(h.ws.costScopePath, 'utf-8')), 'costMetric')).toBe(DEFAULT_COST_SCOPE.costMetric);
  });

  it('surfaces a broken hand edit instead of overwriting it', async () => {
    const h = await scopeApp({ data: 'none' });
    await writeFile(h.ws.costScopePath, 'costMetric: 12\nrules: []\n');
    await expect(h.ipc.invoke('cost-scope:get-config')).rejects.toThrow('costScope.costMetric');
    expect(await readFile(h.ws.costScopePath, 'utf-8')).toBe('costMetric: 12\nrules: []\n');
  });
});

describe('cost-scope:save-config', () => {
  it('persists a validated scope and drops the cached one', async () => {
    const h = await scopeApp({ data: 'none' });
    await h.app.getCostScope();
    await h.ipc.invoke('cost-scope:save-config', scope([EXCLUDE_EC2]));
    expect(h.app.state.costScope).toBeNull();
    const saved = parse(await readFile(h.ws.costScopePath, 'utf-8'));
    expect(at(saved, 'costMetric')).toBe('billed');
    expect(list(at(saved, 'rules')).map(r => at(r, 'id'))).toEqual(['no-ec2']);
  });

  it('refuses a rule on a dimension that does not exist, and an invalid payload', async () => {
    const h = await scopeApp({ data: 'none' });
    const before = await readFile(h.ws.costScopePath, 'utf-8');
    const dangling = { ...EXCLUDE_EC2, conditions: [{ dimensionId: 'nope', values: ['x'] }] };
    await expect(h.ipc.invoke('cost-scope:save-config', scope([dangling])))
      .rejects.toThrow("Rule 'No EC2' references unknown dimension 'nope'. Available: ");
    await expect(h.ipc.invoke('cost-scope:save-config', { costMetric: 'billed' })).rejects.toThrow('costScope.rules');
    expect(await readFile(h.ws.costScopePath, 'utf-8')).toBe(before);
  });

  // A GCP-only workspace has no Service Code dimension (no provider fills
  // it), but the built-in AWS Premium Support rule names it, and every save
  // carries the built-in rules.
  it('saves a rule on a dimension no configured provider fills, and still refuses an unknown one', async () => {
    const h = await scopeApp({ data: 'none' });
    await writeFile(h.ws.configPath, configYaml(gcpProviderYaml('gcp-only')));
    h.app.invalidateConfig();
    h.app.invalidateDimensions();
    await h.ipc.invoke('cost-scope:save-config', DEFAULT_COST_SCOPE);
    const saved = parse(await readFile(h.ws.costScopePath, 'utf-8'));
    expect(list(at(saved, 'rules')).map(r => at(r, 'conditions', 0, 'dimensionId'))).toContain('service_code');

    const dangling = { ...EXCLUDE_EC2, conditions: [{ dimensionId: 'nope', values: ['x'] }] };
    await expect(h.ipc.invoke('cost-scope:save-config', scope([dangling])))
      .rejects.toThrow("Rule 'No EC2' references unknown dimension 'nope'.");
  });

  // A rule saved on the retired Provider dimension matches nothing; it must
  // not block every later save of the cost scope.
  it('saves a rule on the retired Provider dimension', async () => {
    const h = await scopeApp({ data: 'none' });
    const onProvider = { ...EXCLUDE_EC2, conditions: [{ dimensionId: 'provider', values: ['aws-main'] }] };
    await h.ipc.invoke('cost-scope:save-config', scope([onProvider]));
    const saved = parse(await readFile(h.ws.costScopePath, 'utf-8'));
    expect(list(at(saved, 'rules')).map(r => at(r, 'conditions', 0, 'dimensionId'))).toContain('provider');
  });

  it('saves a disabled rule whose added condition is still blank, and refuses it enabled', async () => {
    const h = await scopeApp({ data: 'none' });
    await h.ipc.invoke('cost-scope:save-config', scope([{ ...EXCLUDE_EC2_DRAFT, enabled: false }]));
    const reloaded = list(at(await h.ipc.invoke('cost-scope:get-config'), 'rules')).find(r => at(r, 'id') === 'no-ec2');
    expect(at(reloaded, 'enabled')).toBe(false);
    expect(at(reloaded, 'conditions')).toEqual(EXCLUDE_EC2_DRAFT.conditions);

    const before = await readFile(h.ws.costScopePath, 'utf-8');
    await expect(h.ipc.invoke('cost-scope:save-config', scope([EXCLUDE_EC2_DRAFT])))
      .rejects.toThrow('costScope.rules[0].conditions[1].values must have at least one entry unless matchMissing is true or the rule is disabled');
    expect(await readFile(h.ws.costScopePath, 'utf-8')).toBe(before);
  });
});

describe('cost-scope:preview', () => {
  it('splits the picked period into kept and excluded cost, per rule and combined', async () => {
    const h = await scopeApp({ data: 'synthetic', now: () => FEBRUARY_READABLE_NOW_MS });
    const disabled = { ...EXCLUDE_EC2, id: 'off', name: 'Off', enabled: false };
    const result = await h.ipc.invoke('cost-scope:preview', scope([EXCLUDE_EC2, disabled]), FEBRUARY);
    expect(result).toMatchObject({ windowDays: 28, startDate: '2026-02-01', endDate: '2026-02-28' });
    const unscoped = num(at(result, 'unscopedTotalCost'));
    const excluded = num(at(result, 'combined', 'excludedCost'));
    expect(excluded).toBeGreaterThan(0);
    expect(num(at(result, 'scopedTotalCost'))).toBeCloseTo(unscoped - excluded, 6);
    // Only enabled rules are tallied.
    expect(list(at(result, 'perRule')).map(r => at(r, 'ruleId'))).toEqual(['no-ec2']);
    expect(num(at(result, 'perRule', 0, 'excludedCost'))).toBeCloseTo(excluded, 6);
    expect(at(result, 'combined', 'excludedRows')).toBe(at(result, 'perRule', 0, 'excludedRows'));

    const days = list(at(result, 'dailyTotals'));
    expect(days).toHaveLength(28);
    expect(days.reduce<number>((n, d) => n + num(at(d, 'keptCost')) + num(at(d, 'excludedCost')), 0)).toBeCloseTo(unscoped, 4);

    const samples = list(at(result, 'sampleRows'));
    expect(samples.length).toBeGreaterThan(0);
    const excludedSamples = samples.filter(r => at(r, 'excluded') === true);
    expect(excludedSamples.length).toBeGreaterThan(0);
    expect(excludedSamples.every(r => at(r, 'service') === 'Amazon Elastic Compute Cloud')).toBe(true);
    expect(at(samples[0], 'date')).toMatch(/^2026-02-\d{2}$/);
    expect(at(samples[0], 'tags')).toEqual(expect.any(Object));
    expect(num(at(result, 'sampleTotalRowCount'))).toBe(1403);
    expect(list(at(result, 'tagColumns')).map(t => at(t, 'label'))).toEqual(expect.arrayContaining(['Team', 'Environment']));
  });

  // FIXTURE_NOW_MS is 2026-03-01: the draft's 7-day lag leaves Feb 22 as the newest day.
  it('stops the picked period at the draft scope\'s freshness lag', async () => {
    const h = await scopeApp();
    const result = await h.ipc.invoke('cost-scope:preview', { ...scope([EXCLUDE_EC2]), lagDays: 7 }, FEBRUARY);
    expect(result).toMatchObject({ windowDays: 22, startDate: '2026-02-01', endDate: '2026-02-22' });
    expect(at(list(at(result, 'dailyTotals')).at(-1), 'date')).toBe('2026-02-22');

    const lagged = { start: '2026-02-25', end: '2026-02-28' };
    expect(await h.ipc.invoke('cost-scope:preview', { ...scope([EXCLUDE_EC2]), lagDays: 7 }, lagged))
      .toMatchObject({ windowDays: 4, startDate: '2026-02-25', endDate: '2026-02-28', unscopedTotalCost: 0, dailyTotals: [] });
  });

  // Adding a condition must not blank the preview: until it has a value, the
  // rule previews as it was, whether it is enabled or not.
  it('previews a rule whose added condition is still blank as the rule without it', async () => {
    const h = await scopeApp();
    const without = await h.ipc.invoke('cost-scope:preview', scope([EXCLUDE_EC2]), FEBRUARY);
    const disabledDraft = { ...EXCLUDE_EC2_DRAFT, id: 'off', enabled: false };
    const drafted = await h.ipc.invoke('cost-scope:preview', scope([EXCLUDE_EC2_DRAFT, disabledDraft]), FEBRUARY);
    expect(num(at(drafted, 'combined', 'excludedCost'))).toBeGreaterThan(0);
    expect(at(drafted, 'combined')).toEqual(at(without, 'combined'));
    expect(at(drafted, 'perRule')).toEqual(at(without, 'perRule'));
    expect(at(drafted, 'scopedTotalCost')).toEqual(at(without, 'scopedTotalCost'));
  });

  it('treats a rule on an unknown dimension as excluding nothing, and no rules as no exclusion', async () => {
    const h = await scopeApp();
    const dangling = { ...EXCLUDE_EC2, id: 'dangling', conditions: [{ dimensionId: 'nope', values: ['x'] }] };
    const result = await h.ipc.invoke('cost-scope:preview', scope([dangling]), FEBRUARY);
    expect(at(result, 'perRule')).toEqual([{ ruleId: 'dangling', excludedCost: 0, excludedRows: 0 }]);
    expect(at(result, 'combined')).toEqual({ excludedCost: 0, excludedRows: 0 });

    const none = await h.ipc.invoke('cost-scope:preview', scope([]), FEBRUARY);
    expect(num(at(none, 'scopedTotalCost'))).toBeCloseTo(num(at(none, 'unscopedTotalCost')), 6);
  });

  it('blanks the columns a GCP source leaves empty', async () => {
    const h = await scopeApp({ config: 'multi', data: 'synthetic' });
    await writeFile(h.ws.configPath, configYaml(gcpProviderYaml(FIXTURE_GCP_PROVIDER)));
    const result = await h.ipc.invoke('cost-scope:preview', scope([]), FEBRUARY);
    expect(num(at(result, 'sampleTotalRowCount'))).toBeGreaterThan(0);
    // GCP's FOCUS export has no x_Operation: its rows carry no operation.
    expect(list(at(result, 'sampleRows')).every(r => at(r, 'operation') === '')).toBe(true);
  });

  // DuckDB keeps the short-description join under the sample's row listing,
  // so the sample reads a source without it unless a rule names the column.
  it('samples without the short-description join, unless a rule names the column', async () => {
    const h = await scopeApp();
    const sampleSql = (): string => h.db.statements.filter(sql => sql.includes('ROW_NUMBER() OVER')).at(-1) ?? '';
    await h.ipc.invoke('cost-scope:preview', scope([EXCLUDE_EC2]), FEBRUARY);
    expect(sampleSql()).toContain('FROM ranked');
    expect(sampleSql()).not.toContain('short_description');

    const byShortDescription = { ...EXCLUDE_EC2, id: 'short', conditions: [{ dimensionId: 'short_description', values: ['no such charge'] }] };
    const result = await h.ipc.invoke('cost-scope:preview', scope([byShortDescription]), FEBRUARY);
    expect(sampleSql()).toContain('AS short_descriptions');
    expect(list(at(result, 'sampleRows')).length).toBeGreaterThan(0);
    expect(at(result, 'combined')).toEqual({ excludedCost: 0, excludedRows: 0 });
  });

  it('previews without tag columns when no tag dimension is configured', async () => {
    const h = await scopeApp();
    await writeFile(h.ws.dimensionsPath, 'builtIn:\n  - name: service\n    label: Service\n    field: service\ntags: []\n');
    const result = await h.ipc.invoke('cost-scope:preview', scope([EXCLUDE_EC2]), FEBRUARY);
    expect(at(result, 'tagColumns')).toEqual([]);
    expect(at(result, 'sampleRows', 0, 'tags')).toEqual({});
  });

  it('returns the zero preview when no provider has data in the window', async () => {
    const h = await scopeApp();
    const result = await h.ipc.invoke('cost-scope:preview', scope([EXCLUDE_EC2]), { start: '2025-06-01', end: '2025-06-30' });
    expect(result).toEqual({
      windowDays: 30, startDate: '2025-06-01', endDate: '2025-06-30',
      perRule: [{ ruleId: 'no-ec2', excludedCost: 0, excludedRows: 0 }],
      combined: { excludedCost: 0, excludedRows: 0 },
      unscopedTotalCost: 0, scopedTotalCost: 0, dailyTotals: [], sampleRows: [], sampleTotalRowCount: 0, tagColumns: [],
    });
    expect(queryStatements(h.db)).toEqual([]);
  });

  it('defaults to the trailing window before the lag when no valid period is picked', async () => {
    const h = await scopeApp();
    const result = await h.ipc.invoke('cost-scope:preview', { ...scope([]), lagDays: 1 }, { start: '2026-02-10', end: '2026-02-01' });
    expect(at(result, 'windowDays')).toBe(30);
    expect(at(result, 'endDate')).toBe('2026-02-28');
  });

  it('refuses an invalid scope payload', async () => {
    const h = await scopeApp();
    await expect(h.ipc.invoke('cost-scope:preview', { costMetric: 'nope', rules: [] }, FEBRUARY)).rejects.toThrow('costScope.costMetric must be one of');
  });
});

describe('cost-scope:reveal-folder', () => {
  it('shows the cost scope file in the file manager', async () => {
    const h = await scopeApp({ data: 'none' });
    await h.ipc.invoke('cost-scope:reveal-folder');
    expect(shell.showItemInFolder).toHaveBeenCalledWith(h.ws.costScopePath);
  });
});
