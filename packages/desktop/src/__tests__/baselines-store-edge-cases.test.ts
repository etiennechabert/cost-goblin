import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  asDimensionId,
  asDollars,
  asProviderName,
  asTagValue,
  computeOrgAccountsDigest,
  computeShapeSignature,
  logger,
} from '@costgoblin/core';
import type {
  BaselineRecomputeStatus,
  BaselineRecord,
  BaselineScope,
  BaselinesDiscoveryConfig,
  Clock,
  CostScopeConfig,
  DimensionId,
  DimensionsConfig,
  ProviderSourceSpec,
  ProviderType,
  TagValue,
} from '@costgoblin/core';
import { BaselineStore, type BaselineEngineDeps } from '../main/baselines-store.js';
import type { RawRow } from '../main/duckdb-client.js';
import { errno } from './helpers/errno.js';

// Pass-through fs, so a case can fail one read, write or rename of a state
// file. mockReset() in afterEach puts the pass-through back.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(actual.readFile),
    rename: vi.fn(actual.rename),
    writeFile: vi.fn(actual.writeFile),
  };
});

const fsActual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

afterEach(() => {
  vi.mocked(readFile).mockReset();
  vi.mocked(rename).mockReset();
  vi.mocked(writeFile).mockReset();
  vi.restoreAllMocks();
});

/** BaselineStore paths the DuckDB-backed suite (baselines-store.test.ts) does
 *  not reach: hand-edited or corrupt state files, list filters and sorts,
 *  discovery's skip/fallback branches, rollup routing decisions and drift
 *  edge cases. Queries are answered by a scripted engine keyed on the SQL
 *  builder's output shape, so each case controls exactly what "the data"
 *  returns. */

const PROVIDER = asProviderName('aws-main');
// 2026-03-04; with the default 2-day lag every window ends 2026-03-02.
const NOW = Date.UTC(2026, 2, 4, 12);
const clock: Clock = () => NOW;
const QUERY_END = '2026-03-02';
const LOOKBACK_START = '2025-03-02';
// getDrift's windows: end - (30 - 1) days, end - (365 - 1) days.
const TRAILING_START = '2026-02-01';
const BAND_START = '2025-03-03';

const DIMS: DimensionsConfig = {
  builtIn: [
    { name: asDimensionId('account_id'), label: 'Account', field: 'account_id' },
    { name: asDimensionId('service'), label: 'Service', field: 'service' },
  ],
  tags: [],
};
const COST_SCOPE: CostScopeConfig = { costMetric: 'billed', rules: [], lagDays: 2 };
const SYNCED: readonly ProviderSourceSpec[] = [{ name: PROVIDER, type: 'aws', availablePeriods: ['2025-12', '2026-01', '2026-02', '2026-03'] }];

interface QueryCall { readonly sql: string; readonly params: readonly unknown[]; readonly materialized: boolean }
type Answer = { readonly rows: readonly RawRow[] } | { readonly reject: unknown };

/** Stand-in for the DuckDB worker: records every prepared query and answers it
 *  by which builder produced it. */
class FakeEngine {
  readonly calls: QueryCall[] = [];
  cardinality: Answer = { rows: [{ account_id: 3n, service: 4n, row_count: 10_000n }] };
  totals: readonly RawRow[] = [];
  daily: Answer = { rows: [] };
  dailyCosts: (params: readonly unknown[]) => readonly RawRow[] | Promise<readonly RawRow[]> = () => [];

  async run(sql: string, params: readonly unknown[], materialized?: boolean): Promise<RawRow[]> {
    this.calls.push({ sql, params, materialized: materialized === true });
    if (sql.includes('AS row_count')) {
      const answer = this.cardinality;
      if ('reject' in answer) throw answer.reject;
      return [...answer.rows];
    }
    if (sql.startsWith('WITH per_day')) {
      const answer = this.daily;
      if ('reject' in answer) throw answer.reject;
      return [...answer.rows];
    }
    if (sql.includes('AS total')) return [...this.totals];
    if (sql.includes('AS group_name')) return [...await this.dailyCosts(params)];
    throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
  }

  callsOf(kind: 'probe' | 'totals' | 'discovery' | 'dailyCosts'): QueryCall[] {
    return this.calls.filter(c => {
      if (kind === 'probe') return c.sql.includes('AS row_count');
      if (kind === 'discovery') return c.sql.startsWith('WITH per_day');
      if (kind === 'totals') return !c.sql.startsWith('WITH per_day') && c.sql.includes('AS total');
      return c.sql.includes('AS group_name');
    });
  }
}

function makeDeps(stateDir: string, engine: FakeEngine, overrides: Partial<BaselineEngineDeps> = {}): BaselineEngineDeps {
  return {
    dataDir: '/data',
    stateDir,
    getFirstProviderName: () => Promise.resolve(PROVIDER),
    getQueryProviders: () => Promise.resolve(SYNCED),
    getQueryDimensions: () => Promise.resolve(DIMS),
    getCostScope: () => Promise.resolve(COST_SCOPE),
    getAccountMap: () => Promise.resolve(new Map<string, string>()),
    getAccountReverseMap: () => Promise.resolve(new Map<string, readonly string[]>()),
    getOrgTreeConfig: () => Promise.resolve({ tree: [] }),
    runPreparedQuery: (sql, params, materialized) => engine.run(sql, params, materialized),
    rollupStore: { getBuiltSignature: () => null, resolveSource: () => undefined },
    ...overrides,
  };
}

function filterScope(entries: Record<string, readonly string[]>): BaselineScope {
  const filters: Partial<Record<DimensionId, readonly TagValue[]>> = {};
  for (const [dim, values] of Object.entries(entries)) filters[asDimensionId(dim)] = values.map(asTagValue);
  return { kind: 'filter', filters };
}

/** A persisted spec as baselines.json stores it. */
function specJson(id: string, scope: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    source: 'manual',
    scope,
    basis: { costMetric: 'billed', rules: [], lagDays: 2 },
    basisSnapshotAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

const svcSpec = (id: string, service: string): Record<string, unknown> => specJson(id, { kind: 'filter', filters: { service: [service] } });

/** `count` consecutive daily points ending on `end`, cost by day index. */
function series(count: number, end: string, cost: (i: number) => number): { date: string; cost: number }[] {
  const endMs = Date.parse(`${end}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) => ({
    date: new Date(endMs - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10),
    cost: cost(i),
  }));
}

async function writeState(dir: string, specs: unknown, data?: unknown): Promise<void> {
  await writeFile(join(dir, 'baselines.json'), typeof specs === 'string' ? specs : JSON.stringify(specs));
  if (data !== undefined) await writeFile(join(dir, 'baselines-data.json'), typeof data === 'string' ? data : JSON.stringify(data));
}

async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(await fsActual.readFile(path, 'utf-8'));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`${path} is not a JSON object`);
  return { ...parsed };
}


/** The persisted spec entries of a baselines.json. */
async function baselinesOf(path: string): Promise<Record<string, unknown>[]> {
  const list = (await readJsonObject(path))['baselines'];
  if (!Array.isArray(list)) throw new Error(`${path} holds no baselines list`);
  return list.map((b: unknown) => (typeof b === 'object' && b !== null ? { ...b } : {}));
}

function keysOf(value: unknown): string[] {
  return typeof value === 'object' && value !== null ? Object.keys(value).sort() : [];
}

function ids(records: readonly BaselineRecord[]): string[] {
  return records.map(r => r.spec.id);
}

function recordOf(records: readonly BaselineRecord[], id: string): BaselineRecord {
  const record = records.find(r => r.spec.id === id);
  if (record === undefined) throw new Error(`no record ${id}`);
  return record;
}

function filterValues(scope: BaselineScope): Record<string, string[]> {
  if (scope.kind !== 'filter') return {};
  return Object.fromEntries(Object.entries(scope.filters).map(([k, v]) => [k, (v ?? []).map(String)]));
}

const tmpDirs: string[] = [];
async function newStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cg-baselines-edge-'));
  tmpDirs.push(dir);
  return dir;
}

afterAll(async () => {
  for (const d of tmpDirs) await rm(d, { recursive: true, force: true });
});

describe('BaselineStore — persisted state', () => {
  it('reads a specs file with no baselines list and a data file with no history as empty', async () => {
    const dir = await newStateDir();
    await writeState(dir, { version: 1, meta: {} }, { version: 1 });
    const store = new BaselineStore(dir, clock);

    await expect(store.list(makeDeps(dir, new FakeEngine()), {})).resolves.toMatchObject({ total: 0, items: [] });
  });

  it('keeps every valid baseline, hides the specs that fail validation and writes them back', async () => {
    const dir = await newStateDir();
    const tagged = specJson('tagged', { kind: 'filter', filters: { tag_team: ['payments'] } });
    await writeState(dir, {
      baselines: [
        svcSpec('svc', 'EC2'),
        specJson('view', { kind: 'view', viewId: 'v-finance' }),
        // Tag dimensions churn, so a tag-scoped baseline is refused on load.
        tagged,
        // No id: no build can ever load it, so it goes.
        'not a spec',
        { name: 'no id' },
      ],
      meta: { tagged: { triage: { notes: [{ at: '2026-02-01T00:00:00.000Z', text: 'kept' }] }, triageStatus: 'tracking' } },
    }, { history: { tagged: series(2, QUERY_END, () => 3) }, snapshots: { tagged: [] } });
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, new FakeEngine());
    const warn = vi.spyOn(logger, 'warn');

    const result = await store.list(deps, {});

    expect(ids(result.items).sort()).toEqual(['svc', 'view']);
    expect(recordOf(result.items, 'view').scopeLabel).toBe('View: v-finance');
    expect(warn).toHaveBeenCalledWith('baselines: dropped spec entries with no id', { count: 2 });

    // A full save writes the hidden spec back whole: entry, meta and data.
    await store.recompute(deps);
    const doc = await readJsonObject(join(dir, 'baselines.json'));
    expect(doc['baselines']).toContainEqual(tagged);
    expect(doc['baselines']).toHaveLength(3);
    // Named, so the MCP tools leave it out as the app does.
    expect(doc['hidden']).toEqual(['tagged']);
    expect(doc['meta']).toMatchObject({ tagged: { triageStatus: 'tracking', triage: { notes: [{ text: 'kept' }] } } });
    const data = await readJsonObject(join(dir, 'baselines-data.json'));
    expect(data['history']).toMatchObject({ tagged: series(2, QUERY_END, () => 3) });
  });

  it('restores triage metadata and maps the pre-lifecycle status names', async () => {
    const dir = await newStateDir();
    await writeState(dir, {
      baselines: [svcSpec('svc', 'EC2'), svcSpec('rds', 'RDS'), svcSpec('s3', 'S3')],
      meta: {
        svc: {
          triage: {
            notes: [
              { at: '2026-02-01T10:00:00.000Z', text: 'escalated', statusChange: { from: 'interesting', to: 'bogus' }, ticket: 'FIN-12' },
              'not a note',
              { at: 3, text: null },
            ],
          },
          bestAchieved: 12.5,
          triageStatus: 'in-progress',
          userTriaged: true,
        },
        rds: { triageStatus: 'auto-ignored', triage: {} },
        s3: { triageStatus: 'nonsense' },
        orphan: 'not an object',
      },
    });
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, new FakeEngine());

    const { items, counts } = await store.list(deps, {});

    const svc = recordOf(items, 'svc');
    expect(svc.triageStatus).toBe('acting');
    expect(svc.bestAchieved).toBe(12.5);
    expect(svc.triage.notes).toEqual([
      { at: '2026-02-01T10:00:00.000Z', text: 'escalated', statusChange: { from: 'tracking', to: 'new' }, ticket: 'FIN-12' },
      { at: '', text: '' },
    ]);
    expect(recordOf(items, 'rds').triageStatus).toBe('ignored');
    expect(recordOf(items, 'rds').triage.notes).toEqual([]);
    expect(recordOf(items, 's3').triageStatus).toBe('new');
    expect(counts).toMatchObject({ all: 3, open: 2, acting: 1, ignored: 1, new: 1 });

    // The user-set status survives the next save as an explicit pin.
    await store.setConfig(deps, store.effectiveConfig());
    const meta = (await readJsonObject(join(dir, 'baselines.json')))['meta'];
    expect(meta).toMatchObject({ svc: { triageStatus: 'acting', userTriaged: true, bestAchieved: 12.5 } });
  });

  it('reads stored history and snapshots, tolerating malformed entries', async () => {
    const dir = await newStateDir();
    await writeState(dir, { baselines: [svcSpec('svc', 'EC2'), svcSpec('rds', 'RDS')] }, {
      history: { svc: [{ date: '2026-02-01', cost: 5 }, 'junk', { date: '2026-02-02', cost: 'x' }], rds: 'not a list' },
      snapshots: {
        svc: [
          { date: '2026-03-01', lower: 1, upper: 2, current: 3, potential: 4, realized: 5, status: 'over' },
          { date: '2026-03-02', status: 'sideways' },
          'junk',
        ],
        rds: 'not a list',
      },
    });
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, new FakeEngine());

    const svc = await store.getDetail(deps, 'svc');
    expect(svc?.dailyHistory).toEqual([{ date: '2026-02-01', cost: 5 }, { date: '2026-02-02', cost: 0 }]);
    expect(svc?.snapshots).toEqual([
      { date: '2026-03-01', lower: 1, upper: 2, current: 3, potential: 4, realized: 5, status: 'over' },
      { date: '2026-03-02', lower: 0, upper: 0, current: 0, potential: 0, realized: 0, status: 'insufficient-data' },
    ]);
    const rds = await store.getDetail(deps, 'rds');
    expect(rds?.dailyHistory).toEqual([]);
    expect(rds?.snapshots).toEqual([]);
    await expect(store.getSnapshots(deps, 'rds')).resolves.toEqual([]);
  });

  // computeCurrent reads every history date through Date.parse. A persisted
  // date that isn't a calendar day became an invalid Date and threw, so one
  // corrupt point failed list() for every baseline: the view wouldn't load.
  it.each([
    ['a number', { date: 7, cost: 1 }],
    ['not a date', { date: 'garbage', cost: 1 }],
    ['month 13, day 45', { date: '2026-13-45', cost: 1 }],
    // Shape-valid, so isDateString alone keeps it; Date.parse rolls it into March.
    ['February 31st', { date: '2026-02-31', cost: 1 }],
    ['missing', { cost: 1 }],
  ])('skips a history point whose date is %s, so list() and getDetail() still resolve', async (_label, point) => {
    const dir = await newStateDir();
    await writeState(dir, { baselines: [svcSpec('svc', 'EC2')] }, { history: { svc: [point] } });
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, new FakeEngine());

    const record = recordOf((await store.list(deps, {})).items, 'svc');
    expect(record.status).toBe('insufficient-data');
    expect(record.current).toBeNull();
    expect((await store.getDetail(deps, 'svc'))?.dailyHistory).toEqual([]);
  });

  it('derives a record from the valid days around malformed ones, and saves only those', async () => {
    const dir = await newStateDir();
    await writeState(dir, { baselines: [svcSpec('svc', 'EC2'), svcSpec('other', 'S3')] }, {
      history: { svc: [
        { date: 7, cost: 1 },
        { date: '2026-02-01', cost: 10 },
        { date: 'garbage', cost: 1 },
        { date: '2026-02-02', cost: 20 },
        { date: '2026-02-31', cost: 1 },
      ] },
    });
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, new FakeEngine());

    const detail = await store.getDetail(deps, 'svc');
    expect(detail?.dailyHistory).toEqual([{ date: '2026-02-01', cost: 10 }, { date: '2026-02-02', cost: 20 }]);
    expect(detail?.record.current).toEqual({ avgDaily: 15, windowStart: '2026-02-01', windowEnd: '2026-02-02', days: 2 });

    // Deleting a baseline rewrites the data file.
    await store.delete(deps, 'other');
    const data = await readJsonObject(join(dir, 'baselines-data.json'));
    expect(data['history']).toEqual({ svc: [{ date: '2026-02-01', cost: 10 }, { date: '2026-02-02', cost: 20 }] });
  });

  it('falls back field by field from a hand-edited discovery config', async () => {
    const dir = await newStateDir();
    await writeState(dir, {
      config: { lookbackDays: 'a year', windowDays: 0, lowerPct: 'low', upperPct: 95, minMonthlyCost: 50, minSavings: 'none', reopenPct: 20, grainDimensions: 'service' },
      baselines: [],
    });
    const store = new BaselineStore(dir, clock);
    await store.list(makeDeps(dir, new FakeEngine()), {});

    expect(store.getConfigState()).toEqual({
      isCustom: true,
      config: { lookbackDays: 365, windowDays: 30, lowerPct: 10, upperPct: 95, minMonthlyCost: 50, minSavings: 0, reopenPct: 20, grainDimensions: [] },
    });

    const other = await newStateDir();
    await writeState(other, {
      config: { lookbackDays: 90, windowDays: 14, lowerPct: 5, minMonthlyCost: 'cheap', minSavings: 10, reopenPct: 'often', grainDimensions: ['service', 7] },
      baselines: [],
    });
    const otherStore = new BaselineStore(other, clock);
    await otherStore.list(makeDeps(other, new FakeEngine()), {});

    expect(otherStore.getConfigState().config).toEqual({
      lookbackDays: 90, windowDays: 14, lowerPct: 5, upperPct: 90, minMonthlyCost: 100, minSavings: 10, reopenPct: 15, grainDimensions: ['service'],
    });
  });

  it('drops the history and snapshots of baselines that no longer exist on the next save', async () => {
    const dir = await newStateDir();
    const pts = series(3, QUERY_END, () => 1);
    await writeState(dir, { baselines: [svcSpec('svc', 'EC2'), svcSpec('other', 'S3')] }, { history: { svc: pts, ghost: pts }, snapshots: { ghost: [] } });
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, new FakeEngine());
    await store.list(deps, {});

    await store.delete(deps, 'other');

    const data = await readJsonObject(join(dir, 'baselines-data.json'));
    expect(keysOf(data['history'])).toEqual(['svc']);
    expect(keysOf(data['snapshots'])).toEqual([]);
  });
  describe('a state file that cannot be read', () => {
    // User-authored state: a manual baseline with a note, a manual band and a
    // triage status, a discovered one, and a custom discovery config. Nothing
    // can rebuild any of it.
    const CUSTOM: BaselinesDiscoveryConfig = {
      lookbackDays: 90, windowDays: 14, lowerPct: 5, upperPct: 95,
      minMonthlyCost: asDollars(250), minSavings: asDollars(10), reopenPct: 20, grainDimensions: [asDimensionId('service')],
    };
    const PERSISTED = {
      version: 1,
      config: CUSTOM,
      baselines: [
        specJson('manual', { kind: 'filter', filters: { service: ['EC2'] } }, { name: 'EC2 spend', manualBand: { mode: 'absolute', lower: 10, upper: 20 } }),
        specJson('found', { kind: 'filter', filters: { service: ['S3'] } }, { source: 'discovered' }),
      ],
      meta: {
        manual: { triage: { notes: [{ at: '2026-02-01T00:00:00.000Z', text: 'right-sizing', ticket: 'COST-7' }] }, triageStatus: 'acting', userTriaged: true },
        found: { triage: { notes: [] } },
      },
    };
    const PERSISTED_TEXT = JSON.stringify(PERSISTED, null, 2);
    const DATA_TEXT = JSON.stringify({ version: 1, history: { manual: series(3, QUERY_END, () => 15) }, snapshots: {} }, null, 2);

    let dir = '';
    let specsPath = '';
    let dataPath = '';
    const setAside = async (name: string): Promise<string[]> => (await readdir(dir)).filter(f => f.startsWith(`${name}.corrupt-`));
    /** Fail each read of `path` with the next of `codes`; `always` repeats the last. */
    const failReads = (path: string, codes: readonly string[], always: boolean): void => {
      const queue = [...codes];
      vi.mocked(readFile).mockImplementation((file, options) => {
        const code = file === path ? (always && queue.length === 1 ? queue[0] : queue.shift()) : undefined;
        return code === undefined ? fsActual.readFile(file, options) : Promise.reject(errno(code));
      });
    };

    beforeEach(async () => {
      dir = await newStateDir();
      specsPath = join(dir, 'baselines.json');
      dataPath = join(dir, 'baselines-data.json');
      await fsActual.writeFile(specsPath, PERSISTED_TEXT);
      await fsActual.writeFile(dataPath, DATA_TEXT);
    });

    it('fails a post-sync recompute without writing, and loads everything once the file reads again', async () => {
      failReads(specsPath, ['EIO'], true);
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, new FakeEngine());

      await store.recompute(deps);

      expect(store.getStatus()).toMatchObject({ state: 'error', message: expect.stringContaining('EIO') });
      expect(await fsActual.readFile(specsPath, 'utf-8')).toBe(PERSISTED_TEXT);
      expect(await fsActual.readFile(dataPath, 'utf-8')).toBe(DATA_TEXT);

      vi.mocked(readFile).mockReset();
      await store.recompute(deps);
      expect(store.getStatus()).toMatchObject({ state: 'idle' });

      const manual = recordOf((await store.list(deps, {})).items, 'manual');
      expect(manual.triageStatus).toBe('acting');
      expect(manual.triage.notes.map(n => n.text)).toEqual(['right-sizing']);
      expect(manual.spec.manualBand).toEqual({ mode: 'absolute', lower: 10, upper: 20 });
      expect(store.getConfigState()).toEqual({ config: CUSTOM, isCustom: true });
      const doc = await readJsonObject(specsPath);
      expect(doc['config']).toEqual(CUSTOM);
      expect(doc['meta']).toMatchObject({ manual: { triageStatus: 'acting', triage: { notes: [{ ticket: 'COST-7' }] } } });
    });

    it('rejects every read and write while the load fails, leaving both files as they were', async () => {
      failReads(specsPath, ['EIO'], true);
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, new FakeEngine());

      await expect(store.list(deps, {})).rejects.toMatchObject({ code: 'EIO' });
      await expect(store.create(deps, { scope: filterScope({ service: ['Lambda'] }) })).rejects.toMatchObject({ code: 'EIO' });
      await expect(store.setConfig(deps, { ...CUSTOM, windowDays: 7 })).rejects.toMatchObject({ code: 'EIO' });
      await expect(store.resetConfig(deps)).rejects.toMatchObject({ code: 'EIO' });
      await expect(store.delete(deps, 'manual')).rejects.toMatchObject({ code: 'EIO' });

      expect(writeFile).not.toHaveBeenCalled();
      expect(await fsActual.readFile(specsPath, 'utf-8')).toBe(PERSISTED_TEXT);
      expect(await fsActual.readFile(dataPath, 'utf-8')).toBe(DATA_TEXT);
    });

    it('waits out a read refused with EBUSY, then EMFILE', async () => {
      failReads(specsPath, ['EBUSY', 'EMFILE'], false);
      const store = new BaselineStore(dir, clock);

      const { items } = await store.list(makeDeps(dir, new FakeEngine()), {});

      expect(ids(items).sort()).toEqual(['found', 'manual']);
      expect(vi.mocked(readFile).mock.calls.filter(([file]) => file === specsPath)).toHaveLength(3);
    });

    it('fails closed on a file from a newer format, and never overwrites it', async () => {
      const newer = JSON.stringify({ ...PERSISTED, version: 2 });
      await fsActual.writeFile(specsPath, newer);
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, new FakeEngine());

      await expect(store.list(deps, {})).rejects.toThrow('newer version of CostGoblin');
      await store.recompute(deps);

      expect(store.getStatus()).toMatchObject({ state: 'error' });
      expect(await fsActual.readFile(specsPath, 'utf-8')).toBe(newer);
      expect(await setAside('baselines.json')).toEqual([]);
    });

    it.each([
      ['torn mid-write', PERSISTED_TEXT.slice(0, 200)],
      ['empty', ''],
      ['not an object', '[1, 2]'],
      ['a baselines field that is not a list', '{"version":1,"baselines":{"oops":true}}'],
      ['a meta field that is not an object', '{"version":1,"baselines":[],"meta":[1]}'],
    ])('sets a baselines.json that is %s aside byte for byte, with its data file, and starts afresh', async (_label, contents) => {
      await fsActual.writeFile(specsPath, contents);
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const store = new BaselineStore(dir, clock);

      await store.recompute(makeDeps(dir, new FakeEngine()));

      expect(store.getStatus()).toMatchObject({ state: 'idle' });
      const [specsAside] = await setAside('baselines.json');
      expect(await fsActual.readFile(join(dir, specsAside ?? '?'), 'utf-8')).toBe(contents);
      // The snapshot trend belongs to the specs set aside: restoring them by
      // hand restores it too.
      const [dataAside] = await setAside('baselines-data.json');
      expect(await fsActual.readFile(join(dir, dataAside ?? '?'), 'utf-8')).toBe(DATA_TEXT);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('baselines.json'));
      expect((await readJsonObject(specsPath))['baselines']).toEqual([]);
    });

    it('moves the data file aside first, so a failed move leaves both files for the next load to set aside together', async () => {
      await fsActual.writeFile(specsPath, PERSISTED_TEXT.slice(0, 200));
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      vi.mocked(rename).mockImplementationOnce(async (from, to) => {
        if (from === dataPath) throw errno('EIO');
        await fsActual.rename(from, to);
      });
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, new FakeEngine());

      await expect(store.list(deps, {})).rejects.toMatchObject({ code: 'EIO' });
      expect(await setAside('baselines.json')).toEqual([]);
      expect(await setAside('baselines-data.json')).toEqual([]);

      await expect(store.list(deps, {})).resolves.toMatchObject({ total: 0 });
      const [dataAside] = await setAside('baselines-data.json');
      expect(await fsActual.readFile(join(dir, dataAside ?? '?'), 'utf-8')).toBe(DATA_TEXT);
      expect(await setAside('baselines.json')).toHaveLength(1);
    });

    it.each([
      ['torn mid-write', DATA_TEXT.slice(0, 40)],
      ['not an object', '"not an object"'],
    ])('sets a baselines-data.json that is %s aside and keeps the baselines', async (_label, contents) => {
      await fsActual.writeFile(dataPath, contents);
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, new FakeEngine());

      await store.recompute(deps);

      expect(store.getStatus()).toMatchObject({ state: 'idle' });
      const [aside] = await setAside('baselines-data.json');
      expect(await fsActual.readFile(join(dir, aside ?? '?'), 'utf-8')).toBe(contents);
      expect(await setAside('baselines.json')).toEqual([]);
      expect(ids((await store.list(deps, {})).items)).toContain('manual');
    });

    it('reads a hand-edited file saved with a UTF-8 BOM', async () => {
      await fsActual.writeFile(specsPath, `﻿${PERSISTED_TEXT}`);
      const store = new BaselineStore(dir, clock);

      const { items } = await store.list(makeDeps(dir, new FakeEngine()), {});

      expect(ids(items).sort()).toEqual(['found', 'manual']);
      expect(store.getConfigState().isCustom).toBe(true);
      expect(await setAside('baselines.json')).toEqual([]);
    });

    it('does not latch a load whose dimensions lookup rejected', async () => {
      const store = new BaselineStore(dir, clock);
      const flaky = makeDeps(dir, new FakeEngine(), { getQueryDimensions: () => Promise.reject(new Error('dimensions.yaml unreadable')) });

      await expect(store.list(flaky, {})).rejects.toThrow('dimensions.yaml unreadable');
      // Nothing was committed before the lookup: not even the config.
      expect(store.getConfigState().isCustom).toBe(false);

      expect(ids((await store.list(makeDeps(dir, new FakeEngine()), {})).items).sort()).toEqual(['found', 'manual']);
    });

    it('retries a load that failed while committing what it read', async () => {
      await fsActual.writeFile(specsPath, JSON.stringify({ ...PERSISTED, baselines: [...PERSISTED.baselines, { name: 'no id' }] }));
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined).mockImplementationOnce(() => { throw new Error('log sink closed'); });
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, new FakeEngine());

      await expect(store.list(deps, {})).rejects.toThrow('log sink closed');

      expect(ids((await store.list(deps, {})).items).sort()).toEqual(['found', 'manual']);
    });

    it('makes concurrent first accesses share one load and see the whole state', async () => {
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, new FakeEngine());

      const [a, b] = await Promise.all([store.list(deps, {}), store.list(deps, {})]);

      expect(a.total).toBe(2);
      expect(b.total).toBe(2);
      expect(vi.mocked(readFile).mock.calls.filter(([file]) => file === specsPath)).toHaveLength(1);
    });

    it('loads before setConfig saves, so a store nothing read yet keeps the baselines', async () => {
      const store = new BaselineStore(dir, clock);

      await store.setConfig(makeDeps(dir, new FakeEngine()), { ...CUSTOM, windowDays: 7 });

      const doc = await readJsonObject(specsPath);
      expect(keysOf(doc['meta'])).toEqual(['found', 'manual']);
      expect(doc['config']).toEqual({ ...CUSTOM, windowDays: 7 });
    });
  });

  describe('writes', () => {
    let dir = '';
    let specsPath = '';
    let dataPath = '';

    beforeEach(async () => {
      dir = await newStateDir();
      specsPath = join(dir, 'baselines.json');
      dataPath = join(dir, 'baselines-data.json');
      await writeState(dir, { version: 1, baselines: [svcSpec('svc', 'EC2'), svcSpec('rds', 'RDS')] }, { version: 1, history: { svc: series(3, QUERY_END, () => 1) } });
      vi.mocked(writeFile).mockClear();
    });

    it('rejects a save the system will not rename into place, rather than write the file in place', async () => {
      const before = await fsActual.readFile(specsPath, 'utf-8');
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, new FakeEngine());
      await store.list(deps, {});
      vi.mocked(rename).mockRejectedValue(errno('EPERM'));

      await expect(store.update(deps, 'svc', { name: 'renamed' })).rejects.toMatchObject({ code: 'EPERM' });

      expect(await fsActual.readFile(specsPath, 'utf-8')).toBe(before);
      expect((await readdir(dir)).filter(f => f.endsWith('.tmp'))).toEqual([]);

      // The edit is still in memory, and the next save writes it.
      vi.mocked(rename).mockReset();
      await store.update(deps, 'rds', { name: 'RDS' });
      const names = Object.fromEntries((await baselinesOf(specsPath)).map(b => [b['id'], b['name']]));
      expect(names).toEqual({ svc: 'renamed', rds: 'RDS' });
    });

    it('runs saves one at a time, so a slow earlier save never lands over a newer one', async () => {
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, new FakeEngine());
      await store.list(deps, {});
      let delayed = false;
      vi.mocked(writeFile).mockImplementation(async (file, data, options) => {
        if (!delayed) {
          delayed = true;
          await new Promise(resolve => { setTimeout(resolve, 50); });
        }
        return fsActual.writeFile(file, data, options);
      });

      await Promise.all([
        store.update(deps, 'svc', { name: 'renamed' }),
        store.update(deps, 'rds', { note: { text: 'looked at it' } }),
        store.setConfig(deps, { ...store.effectiveConfig(), windowDays: 21 }),
      ]);

      const doc = await readJsonObject(specsPath);
      expect((await baselinesOf(specsPath)).find(b => b['id'] === 'svc')?.['name']).toBe('renamed');
      expect(doc['meta']).toMatchObject({ rds: { triage: { notes: [{ text: 'looked at it' }] } } });
      expect(doc['config']).toMatchObject({ windowDays: 21 });
    });

    it('leaves the larger data file alone for triage, rename, band and config edits', async () => {
      const dataBefore = await fsActual.readFile(dataPath, 'utf-8');
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, new FakeEngine());
      await store.list(deps, {});

      await store.update(deps, 'svc', { triageStatus: 'tracking', name: 'EC2', manualBand: { mode: 'absolute', lower: 1, upper: 2 } });
      await store.setConfig(deps, { ...store.effectiveConfig(), windowDays: 7 });
      await store.resetConfig(deps);

      const written = vi.mocked(writeFile).mock.calls.map(([file]) => (typeof file === 'string' ? file : ''));
      expect(written.filter(f => f.startsWith(`${specsPath}.`))).toHaveLength(3);
      expect(written.filter(f => f.startsWith(dataPath))).toEqual([]);
      expect(await fsActual.readFile(dataPath, 'utf-8')).toBe(dataBefore);
    });

    it('keeps a baseline whose id is "__proto__", with its meta and history', async () => {
      const spec = JSON.stringify(svcSpec('__proto__', 'EC2'));
      // Literal JSON: an object literal can't hold an own "__proto__" key.
      await fsActual.writeFile(specsPath, `{"version":1,"baselines":[${spec}],"meta":{"__proto__":{"triage":{"notes":[{"at":"2026-02-01","text":"kept"}]}}}}`);
      await fsActual.writeFile(dataPath, `{"version":1,"history":{"__proto__":${JSON.stringify(series(2, QUERY_END, () => 4))}}}`);
      const store = new BaselineStore(dir, clock);
      const engine = new FakeEngine();
      engine.dailyCosts = () => series(2, QUERY_END, () => 4).map(p => ({ ...p, group_name: 'EC2' }));
      const deps = makeDeps(dir, engine);

      await store.recompute(deps);

      const meta = (await readJsonObject(specsPath))['meta'];
      expect(typeof meta === 'object' && meta !== null && Object.hasOwn(meta, '__proto__')).toBe(true);
      const history = (await readJsonObject(dataPath))['history'];
      expect(typeof history === 'object' && history !== null && Object.hasOwn(history, '__proto__')).toBe(true);
    });
  });

  describe('specs that fail validation', () => {
    const WITH_REGION: DimensionsConfig = {
      builtIn: [...DIMS.builtIn, { name: asDimensionId('region'), label: 'Region', field: 'region' }],
      tags: [],
    };

    it('rejoin once their dimension is back, in-session and after a reload, with their triage and data', async () => {
      const dir = await newStateDir();
      const snapshot = { date: '2026-03-01', lower: 1, upper: 2, current: 1.5, potential: 0.5, realized: 0.5, status: 'in-band' };
      await writeState(dir, {
        baselines: [svcSpec('svc', 'EC2'), specJson('eu', { kind: 'filter', filters: { region: ['eu-west-1'] } })],
        meta: { eu: { triage: { notes: [{ at: '2026-02-01T00:00:00.000Z', text: 'watch eu-west-1' }] }, triageStatus: 'tracking', userTriaged: true } },
      }, { history: { eu: series(2, QUERY_END, () => 3) }, snapshots: { eu: [snapshot] } });
      const store = new BaselineStore(dir, clock);
      const engine = new FakeEngine();

      expect(ids((await store.list(makeDeps(dir, engine), {})).items)).toEqual(['svc']);
      await store.recompute(makeDeps(dir, engine));

      // A reload with the dimension back finds them whole.
      const reloaded = new BaselineStore(dir, clock);
      const withRegion = makeDeps(dir, engine, { getQueryDimensions: () => Promise.resolve(WITH_REGION) });
      const eu = recordOf((await reloaded.list(withRegion, {})).items, 'eu');
      expect(eu.triageStatus).toBe('tracking');
      expect(eu.triage.notes.map(n => n.text)).toEqual(['watch eu-west-1']);
      await expect(reloaded.getSnapshots(withRegion, 'eu')).resolves.toEqual([snapshot]);

      // In-session too, before create() can mint a duplicate of their scope.
      expect(ids((await store.list(withRegion, {})).items).sort()).toEqual(['eu', 'svc']);
      await expect(store.create(withRegion, { scope: filterScope({ region: ['eu-west-1'] }) })).rejects.toThrow('already exists');
    });

    it('are dropped by a start-fresh recompute when discovered, like every other discovered baseline', async () => {
      const dir = await newStateDir();
      await writeState(dir, {
        baselines: [
          specJson('eu-manual', { kind: 'filter', filters: { region: ['eu-west-1'] } }),
          specJson('us-found', { kind: 'filter', filters: { region: ['us-east-1'] } }, { source: 'discovered' }),
        ],
      });
      const store = new BaselineStore(dir, clock);

      await store.recompute(makeDeps(dir, new FakeEngine()), { startFresh: true });

      expect(store.getStatus()).toMatchObject({ state: 'idle' });
      expect((await baselinesOf(join(dir, 'baselines.json'))).map(b => b['id'])).toEqual(['eu-manual']);
    });
  });
});

describe('BaselineStore — list', () => {
  it('filters by org-tree owner and by dimension, labelling accounts by name', async () => {
    const dir = await newStateDir();
    await writeState(dir, {
      baselines: [
        specJson('acct', { kind: 'filter', filters: { account_id: ['111111111111'] } }),
        svcSpec('svc', 'EC2'),
        specJson('view', { kind: 'view', viewId: 'v-1' }),
      ],
    });
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, new FakeEngine(), {
      getAccountMap: () => Promise.resolve(new Map([['111111111111', 'payments']])),
      getOrgTreeConfig: () => Promise.resolve({ tree: [{ name: 'eng', children: [{ name: 'payments' }] }] }),
    });

    const all = await store.list(deps, {});
    expect(recordOf(all.items, 'acct').scopeLabel).toBe('payments');
    expect(recordOf(all.items, 'acct').ownerPath).toEqual(['eng', 'payments']);
    expect(recordOf(all.items, 'svc').ownerPath).toBeUndefined();

    expect(ids((await store.list(deps, { owner: 'eng' })).items)).toEqual(['acct']);
    expect(ids((await store.list(deps, { owner: 'finance' })).items)).toEqual([]);
    expect(ids((await store.list(deps, { dimension: asDimensionId('account_id') })).items)).toEqual(['acct']);
    expect(ids((await store.list(deps, { dimension: asDimensionId('service') })).items)).toEqual(['svc']);
  });

  it('sorts by realized saving, by current spend and by scope label', async () => {
    const dir = await newStateDir();
    await writeState(dir, {
      baselines: [svcSpec('flat', 'Flat'), svcSpec('dropped', 'Dropped'), svcSpec('high', 'High')],
    }, {
      history: {
        flat: series(90, QUERY_END, () => 20),
        // Ran at $100/day, then fell to $50/day for the last 30 days.
        dropped: series(90, QUERY_END, i => (i < 60 ? 100 : 50)),
        high: series(90, QUERY_END, () => 70),
      },
    });
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, new FakeEngine());

    const byRealized = (await store.list(deps, { sortBy: 'realized' })).items;
    expect(byRealized[0]?.spec.id).toBe('dropped');
    expect(byRealized[0]?.realizedDaily).toBeGreaterThan(40);

    expect(ids((await store.list(deps, { sortBy: 'current', sortDir: 'asc' })).items)).toEqual(['flat', 'dropped', 'high']);
    expect(ids((await store.list(deps, { sortBy: 'scope', sortDir: 'asc' })).items)).toEqual(['dropped', 'flat', 'high']);
    expect(ids((await store.list(deps, { sortBy: 'scope' })).items)).toEqual(['high', 'flat', 'dropped']);
  });
});

describe('BaselineStore — manual baselines', () => {
  let dir = '';
  let engine: FakeEngine;
  let store: BaselineStore;
  let deps: BaselineEngineDeps;

  beforeEach(async () => {
    dir = await newStateDir();
    engine = new FakeEngine();
    store = new BaselineStore(dir, clock);
    deps = makeDeps(dir, engine);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('builds a View-scoped baseline from the whole view, summing each day, and refuses a second one', async () => {
    engine.dailyCosts = () => [
      { date: '2026-03-01', group_name: 'EC2', cost: 10 },
      { date: '2026-03-01', group_name: 'S3', cost: 5 },
      { date: '2026-02-28', group_name: 'EC2', cost: 20n },
    ];

    const created = await store.create(deps, { scope: { kind: 'view', viewId: 'v-1' }, name: 'Finance view' });

    expect(created.scopeLabel).toBe('View: v-1');
    expect(created.spec.name).toBe('Finance view');
    // No filters: the only bound values are the lookback window's bounds.
    expect(engine.callsOf('dailyCosts').map(c => c.params)).toEqual([[LOOKBACK_START, QUERY_END]]);
    const detail = await store.getDetail(deps, created.spec.id);
    expect(detail?.dailyHistory).toEqual([{ date: '2026-02-28', cost: 20 }, { date: '2026-03-01', cost: 15 }]);
    await expect(store.create(deps, { scope: { kind: 'view', viewId: 'v-1' } })).rejects.toThrow('A baseline for this scope already exists.');
  });

  it('leaves no baseline behind when the query or the save creating it fails, so a retry is not a duplicate', async () => {
    engine.dailyCosts = () => Promise.reject(new Error('duckdb exploded'));

    await expect(store.create(deps, { scope: filterScope({ service: ['EC2'] }) })).rejects.toThrow('duckdb exploded');
    expect((await store.list(deps, {})).total).toBe(0);

    engine.dailyCosts = () => [];
    vi.mocked(rename).mockRejectedValue(errno('EIO'));
    await expect(store.create(deps, { scope: filterScope({ service: ['EC2'] }) })).rejects.toMatchObject({ code: 'EIO' });
    expect((await store.list(deps, {})).total).toBe(0);

    vi.mocked(rename).mockReset();
    await expect(store.create(deps, { scope: filterScope({ service: ['EC2'] }) })).resolves.toMatchObject({ scopeLabel: 'EC2' });
  });

  it('treats a scope listing the same values in another order as the same scope', async () => {
    await store.create(deps, { scope: filterScope({ service: ['S3', 'EC2'] }) });
    await expect(store.create(deps, { scope: filterScope({ service: ['EC2', 'S3'] }) })).rejects.toThrow('already exists');

    await store.create(deps, { scope: filterScope({ account_id: ['111', '111'] }) });
    await expect(store.create(deps, { scope: filterScope({ account_id: ['111', '111'] }) })).rejects.toThrow('already exists');
  });

  it('labels a filter scope with no dimensions "All" and queries it grouped by service', async () => {
    const created = await store.create(deps, { scope: { kind: 'filter', filters: {} } });

    expect(created.scopeLabel).toBe('All');
    expect(engine.callsOf('dailyCosts')[0]?.sql).toContain('AS group_name');
    expect(engine.callsOf('dailyCosts')[0]?.params).toEqual([LOOKBACK_START, QUERY_END]);
  });

  it('logs nothing for a rename or a no-op band reset, and logs a bare note verbatim', async () => {
    const created = await store.create(deps, { scope: filterScope({ service: ['EC2'] }) });
    const id = created.spec.id;

    const renamed = await store.update(deps, id, { name: 'Compute' });
    expect(renamed?.spec.name).toBe('Compute');
    expect(renamed?.triage.notes).toEqual([]);

    const unchanged = await store.update(deps, id, { manualBand: null });
    expect(unchanged?.triage.notes).toEqual([]);
    expect(unchanged?.spec.name).toBe('Compute');

    const noted = await store.update(deps, id, { note: { text: 'checked with finance' } });
    expect(noted?.triage.notes).toHaveLength(1);
    expect(noted?.triage.notes[0]).toEqual({ at: expect.any(String), text: 'checked with finance' });
  });

  it('re-snapshots the cost basis to the active Cost Scope on request, and notes it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-04T12:00:00.000Z') });
    const created = await store.create(deps, { scope: filterScope({ service: ['EC2'] }) });
    const marketplaceAttribution = { enabled: false, rules: [] };
    const switched = makeDeps(dir, engine, { getCostScope: () => Promise.resolve({ costMetric: 'effective', rules: [], marketplaceAttribution }) });
    vi.setSystemTime(new Date('2026-03-05T08:00:00.000Z'));

    const updated = await store.update(switched, created.spec.id, { resnapshotBasis: true });

    expect(created.spec.basisSnapshotAt).toBe('2026-03-04T12:00:00.000Z');
    expect(updated?.spec.basisSnapshotAt).toBe('2026-03-05T08:00:00.000Z');
    expect(updated?.spec.basis).toEqual({ costMetric: 'effective', rules: [], marketplaceAttribution });
    expect(updated?.triage.notes.map(n => n.text)).toEqual(['re-snapshotted cost basis']);
  });

  it('recomputes a single baseline on request and ignores an unknown id', async () => {
    const created = await store.create(deps, { scope: filterScope({ service: ['EC2'] }) });
    const statuses: BaselineRecomputeStatus[] = [];
    store.onStatusChanged(s => { statuses.push(s); });
    const before = engine.callsOf('dailyCosts').length;

    await store.recompute(deps, { only: 'no-such-baseline' });
    expect(engine.callsOf('dailyCosts')).toHaveLength(before);
    expect(store.getStatus().state).toBe('idle');

    await store.recompute(deps, { only: created.spec.id });
    expect(engine.callsOf('dailyCosts')).toHaveLength(before + 1);
    expect(statuses).toContainEqual({ state: 'running', phase: 'computing', done: 0, total: 1 });
    expect(store.getStatus().state).toBe('idle');
  });

  it('reports a recompute that fails with a non-Error by its text', async () => {
    const failing = makeDeps(dir, engine, {
      getQueryDimensions: vi.fn<() => Promise<DimensionsConfig>>().mockRejectedValue('dimensions offline'),
    });

    await store.recompute(failing);

    expect(store.getStatus()).toEqual({ state: 'error', message: 'dimensions offline', lastRun: null });
  });
});

describe('BaselineStore — discovery', () => {
  let dir = '';
  let engine: FakeEngine;

  beforeEach(async () => {
    dir = await newStateDir();
    engine = new FakeEngine();
  });

  it('discovers nothing when no built-in dimension is enabled', async () => {
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine, { getQueryDimensions: () => Promise.resolve({ builtIn: [], tags: [{ tagName: 'team', label: 'Team' }] }) });

    await store.recompute(deps);

    expect(engine.callsOf('probe')).toHaveLength(1);
    expect(engine.callsOf('totals')).toEqual([]);
    expect((await store.list(deps, {})).total).toBe(0);
  });

  it('falls back to every enabled built-in when the cardinality probe comes back empty', async () => {
    engine.totals = [{ account_id: '111', service: 'EC2', total: 5000 }];
    engine.cardinality = { rows: [] };
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine);

    await store.recompute(deps);

    const [record] = (await store.list(deps, {})).items;
    expect(record?.spec.source).toBe('discovered');
    expect(filterValues(record?.spec.scope ?? { kind: 'filter', filters: {} })).toEqual({ account_id: ['111'], service: ['EC2'] });
    expect(engine.callsOf('totals').every(c => c.sql.includes('AS account_id') && c.sql.includes('AS service'))).toBe(true);
  });

  it('runs no cardinality probe when a grain override is set, since only the automatic grain reads it', async () => {
    await writeState(dir, { config: { grainDimensions: ['service'] } });
    engine.totals = [{ service: 'EC2', total: 5000 }];
    const store = new BaselineStore(dir, clock);

    await store.recompute(makeDeps(dir, engine));

    expect(engine.callsOf('probe')).toEqual([]);
    expect(engine.callsOf('totals')).toHaveLength(1);
  });

  it('never mints a discovered duplicate of a manually pinned scope, and refreshes the manual one too', async () => {
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine);
    const manual = await store.create(deps, { scope: filterScope({ service: ['EC2'], account_id: ['111'] }) });
    engine.totals = [
      { account_id: '111', service: 'EC2', total: 5000 },
      { account_id: '222', service: 'S3', total: 9000 },
    ];
    const queriesBefore = engine.callsOf('dailyCosts').length;

    await store.recompute(deps);

    const { items } = await store.list(deps, {});
    expect(items).toHaveLength(2);
    const discovered = items.filter(r => r.spec.source === 'discovered');
    expect(discovered.map(r => filterValues(r.spec.scope))).toEqual([{ account_id: ['222'], service: ['S3'] }]);
    expect(recordOf(items, manual.spec.id).spec.source).toBe('manual');
    expect(engine.callsOf('dailyCosts')).toHaveLength(queriesBefore + 1);
  });

  it('defaults the lag to two days and carries marketplace attribution into discovered baselines', async () => {
    const marketplaceAttribution = { enabled: true, rules: [] };
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine, { getCostScope: () => Promise.resolve({ costMetric: 'billed', rules: [], marketplaceAttribution }) });
    engine.totals = [{ account_id: '111', service: 'EC2', total: 5000 }];

    await store.recompute(deps);

    expect(engine.callsOf('totals')[0]?.params).toEqual([LOOKBACK_START, QUERY_END]);
    const [record] = (await store.list(deps, {})).items;
    expect(record?.spec.basis).toEqual({ costMetric: 'billed', rules: [], marketplaceAttribution });
  });

  it('throttles computing progress to about a hundred updates however many baselines there are', async () => {
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine, {
      getQueryDimensions: () => Promise.resolve({ builtIn: [{ name: asDimensionId('service'), label: 'Service', field: 'service' }], tags: [] }),
    });
    engine.totals = Array.from({ length: 201 }, (_, i) => ({ service: `svc-${String(i)}`, total: 5000 }));
    const computing: { done: number; total: number }[] = [];
    store.onStatusChanged(s => {
      if (s.state === 'running' && s.phase === 'computing') computing.push({ done: s.done, total: s.total });
    });

    await store.recompute(deps);

    // One update per two baselines (step = 201 / 100), plus the final one.
    expect(computing[0]).toEqual({ done: 0, total: 201 });
    expect(computing).toHaveLength(1 + 100 + 1);
    expect(computing.at(-1)).toEqual({ done: 201, total: 201 });
    expect((await store.list(deps, {})).total).toBe(201);
  });

  it('starting fresh re-mints discovered baselines but keeps manual ones', async () => {
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine);
    const manual = await store.create(deps, { scope: filterScope({ service: ['Support'] }) });
    engine.totals = [{ account_id: '111', service: 'EC2', total: 5000 }];
    await store.recompute(deps);
    const discoveredBefore = (await store.list(deps, {})).items.find(r => r.spec.source === 'discovered');
    if (discoveredBefore === undefined) throw new Error('expected a discovered baseline');
    await store.update(deps, discoveredBefore.spec.id, { name: 'Edited by the user' });

    await store.recompute(deps, { startFresh: true });

    const { items } = await store.list(deps, {});
    expect(items.map(r => r.spec.source).sort()).toEqual(['discovered', 'manual']);
    expect(recordOf(items, manual.spec.id).spec.source).toBe('manual');
    const discoveredAfter = items.find(r => r.spec.source === 'discovered');
    expect(discoveredAfter?.spec.id).not.toBe(discoveredBefore.spec.id);
    expect(discoveredAfter?.spec.name).toBeUndefined();
  });

  it('ignores a dimension a filter scope leaves unset', async () => {
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine);
    const filters: Partial<Record<DimensionId, readonly TagValue[]>> = {};
    filters[asDimensionId('service')] = [asTagValue('EC2')];
    filters[asDimensionId('account_id')] = undefined;

    const created = await store.create(deps, { scope: { kind: 'filter', filters } });

    expect(created.scopeLabel).toBe('EC2');
    await expect(store.create(deps, { scope: filterScope({ service: ['EC2'] }) })).rejects.toThrow('already exists');
  });

  it('stops recomputing a baseline the user deletes mid-run', async () => {
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine);
    const first = await store.create(deps, { scope: filterScope({ service: ['svc-a'] }) });
    const second = await store.create(deps, { scope: filterScope({ service: ['svc-b'] }) });
    engine.dailyCosts = async (params) => {
      if (params.includes('svc-a')) await store.delete(deps, second.spec.id);
      return [];
    };
    const queriesForSecond = (): number => engine.callsOf('dailyCosts').filter(c => c.params.includes('svc-b')).length;
    const before = queriesForSecond();

    await store.recompute(deps);

    expect(queriesForSecond()).toBe(before);
    expect(ids((await store.list(deps, {})).items)).toEqual([first.spec.id]);
    await expect(store.getDetail(deps, second.spec.id)).resolves.toBeNull();
  });
});

describe('BaselineStore — a recompute rewrites a baseline only from data it read', () => {
  /** A discovered scope at this file's grain (account_id × service). */
  const grainScope = (account: string, service: string): unknown => ({ kind: 'filter', filters: { account_id: [account], service: [service] } });
  const TREND_SPECS: readonly Record<string, unknown>[] = [
    svcSpec('manual', 'EC2'),
    specJson('view', { kind: 'view', viewId: 'v-1' }),
    // Noted, so the user has invested in it: discovery keeps it when its tuple vanishes.
    specJson('noted', grainScope('111', 'S3'), { source: 'discovered' }),
    specJson('untouched', grainScope('222', 'Lambda'), { source: 'discovered' }),
  ];
  const TREND_IDS = TREND_SPECS.map(s => String(s['id']));

  /** A trend no query can rebuild: one snapshot a day, the last on 2026-03-01
   *  (a run appends its own for 2026-03-04). */
  function trend(cost: number): Record<string, unknown>[] {
    return ['2026-02-27', '2026-02-28', '2026-03-01'].map((date, i) => ({
      date, lower: cost - 2, upper: cost + 2, current: cost + i, potential: 1, realized: 0.5, status: 'in-band',
    }));
  }

  interface Seeded { readonly specsText: string; readonly dataText: string; readonly data: Record<string, unknown> }

  /** Persist TREND_SPECS, each with a three-day history and a snapshot trend. */
  async function seedTrends(dir: string, config: unknown = null): Promise<Seeded> {
    const data = {
      version: 1,
      history: Object.fromEntries(TREND_IDS.map((id, i) => [id, series(3, '2026-03-01', () => 10 + i)])),
      snapshots: Object.fromEntries(TREND_IDS.map((id, i) => [id, trend(10 + i)])),
    };
    await writeState(dir, {
      version: 1,
      config,
      baselines: TREND_SPECS,
      meta: { noted: { triage: { notes: [{ at: '2026-02-01T00:00:00.000Z', text: 'lifecycle rule pending' }] } } },
    }, data);
    return { specsText: await readFile(join(dir, 'baselines.json'), 'utf-8'), dataText: await readFile(join(dir, 'baselines-data.json'), 'utf-8'), data };
  }

  async function filesOf(dir: string): Promise<{ readonly specsText: string; readonly dataText: string }> {
    return { specsText: await readFile(join(dir, 'baselines.json'), 'utf-8'), dataText: await readFile(join(dir, 'baselines-data.json'), 'utf-8') };
  }

  /** `id`'s history and snapshots, as the seed wrote them. */
  async function expectSeeded(store: BaselineStore, deps: BaselineEngineDeps, seeded: Seeded, id: string): Promise<void> {
    const detail = await store.getDetail(deps, id);
    expect(detail?.dailyHistory).toEqual(seededPart(seeded, 'history', id));
    expect(detail?.snapshots).toEqual(seededPart(seeded, 'snapshots', id));
  }

  function seededPart(seeded: Seeded, part: 'history' | 'snapshots', id: string): unknown {
    const byId: unknown = seeded.data[part];
    return typeof byId === 'object' && byId !== null ? Object.entries(byId).find(([k]) => k === id)?.[1] : undefined;
  }

  let dir = '';
  let engine: FakeEngine;

  beforeEach(async () => {
    dir = await newStateDir();
    engine = new FakeEngine();
  });

  // Neither state says anything about a scope's spend: getQueryProviders maps
  // an unreadable costgoblin.yaml to [], and a provider whose months were
  // pruned (or haven't synced yet) has none in the window.
  const NO_DATA: readonly { readonly label: string; readonly providers: readonly ProviderSourceSpec[]; readonly reason: string }[] = [
    { label: 'no provider can be read', providers: [], reason: 'no billing provider is configured, or its configuration could not be read' },
    {
      label: 'no month in the window is synced',
      providers: [{ name: PROVIDER, type: 'aws', availablePeriods: ['2020-01'] }],
      reason: `no billing data is synced locally for ${LOOKBACK_START} to ${QUERY_END}`,
    },
  ];

  describe.each(NO_DATA)('when $label', ({ providers, reason }) => {
    const message = `${reason} — baselines left unchanged`;

    it('a full recompute fails, runs no query and leaves every baseline as it was', async () => {
      const seeded = await seedTrends(dir);
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, engine, { getQueryProviders: () => Promise.resolve(providers) });
      const statuses: BaselineRecomputeStatus[] = [];
      store.onStatusChanged(s => { statuses.push(s); });

      await store.recompute(deps);

      expect(engine.calls).toEqual([]);
      expect(store.getStatus()).toEqual({ state: 'error', message, lastRun: null });
      expect(statuses.some(s => s.state === 'running')).toBe(true);
      await expect(filesOf(dir)).resolves.toEqual({ specsText: seeded.specsText, dataText: seeded.dataText });
      // Memory is intact too: the next save (any edit) writes the seeded trends back.
      await store.update(deps, 'manual', { name: 'EC2 spend' });
      await expect(readJsonObject(join(dir, 'baselines-data.json'))).resolves.toEqual(seeded.data);
    });

    it('a start-fresh recompute wipes no discovered baseline and fails', async () => {
      const seeded = await seedTrends(dir);
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, engine, { getQueryProviders: () => Promise.resolve(providers) });

      await store.recompute(deps, { startFresh: true });

      expect(store.getStatus()).toMatchObject({ state: 'error', message });
      expect(ids((await store.list(deps, {})).items).sort()).toEqual([...TREND_IDS].sort());
      await expect(filesOf(dir)).resolves.toEqual({ specsText: seeded.specsText, dataText: seeded.dataText });
    });

    it('recomputing one baseline fails and leaves it as it was', async () => {
      const seeded = await seedTrends(dir);
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, engine, { getQueryProviders: () => Promise.resolve(providers) });

      await store.recompute(deps, { only: 'view' });

      expect(store.getStatus()).toMatchObject({ state: 'error', message });
      await expectSeeded(store, deps, seeded, 'view');
      await expect(filesOf(dir)).resolves.toEqual({ specsText: seeded.specsText, dataText: seeded.dataText });
    });

    it('still creates a baseline, with no stats until data can be read', async () => {
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, engine, { getQueryProviders: () => Promise.resolve(providers) });

      const created = await store.create(deps, { scope: filterScope({ service: ['EC2'] }) });

      expect(created.stats).toBeNull();
      expect(created.status).toBe('insufficient-data');
      expect(engine.calls).toEqual([]);
    });
  });

  it('a failed cardinality probe fails the run instead of widening the grain', async () => {
    const seeded = await seedTrends(dir);
    engine.cardinality = { reject: 'probe timed out' };
    engine.totals = [{ account_id: '333', service: 'EC2', total: 5000 }];
    const store = new BaselineStore(dir, clock);

    await store.recompute(makeDeps(dir, engine));

    expect(store.getStatus()).toEqual({ state: 'error', message: 'probe timed out', lastRun: null });
    expect(engine.callsOf('totals')).toEqual([]);
    await expect(filesOf(dir)).resolves.toEqual({ specsText: seeded.specsText, dataText: seeded.dataText });
  });

  it('a start-fresh recompute whose discovery query fails wipes no discovered baseline', async () => {
    const seeded = await seedTrends(dir);
    engine.totals = [{ account_id: '333', service: 'EC2', total: 5000 }];
    engine.daily = { reject: new Error('Query cancelled') };
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine);

    await store.recompute(deps, { startFresh: true });

    expect(store.getStatus()).toMatchObject({ state: 'error', message: 'Query cancelled' });
    await expect(filesOf(dir)).resolves.toEqual({ specsText: seeded.specsText, dataText: seeded.dataText });
    // Not wiped in memory either, so the next save can't persist a wipe.
    await store.update(deps, 'manual', { name: 'EC2 spend' });
    expect(ids((await store.list(deps, {})).items).sort()).toEqual([...TREND_IDS].sort());
  });

  it('keeps the baselines a missing provider may hold, while those with rows refresh', async () => {
    const seeded = await seedTrends(dir);
    // aws-second has nothing synced: a tuple or scope with no rows may just be its.
    const partial: readonly ProviderSourceSpec[] = [...SYNCED, { name: asProviderName('aws-second'), type: 'aws', availablePeriods: [] }];
    engine.totals = [{ account_id: '333', service: 'EC2', total: 5000 }];
    engine.daily = { rows: [{ date: '2026-03-01', account_id: '333', service: 'EC2', cost: 30 }] };
    engine.dailyCosts = (params) => (params.includes('EC2') ? [{ date: '2026-03-01', group_name: 'EC2', cost: 20 }] : []);
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine, { getQueryProviders: () => Promise.resolve(partial) });

    await store.recompute(deps);

    expect(store.getStatus().state).toBe('idle');
    expect((await store.getDetail(deps, 'manual'))?.dailyHistory).toEqual([{ date: '2026-03-01', cost: 20 }]);
    // Neither vanished nor spent nothing: the view's query found no rows, and
    // discovery didn't see the two discovered tuples.
    for (const id of ['view', 'noted', 'untouched']) await expectSeeded(store, deps, seeded, id);
    expect((await store.list(deps, {})).total).toBe(TREND_IDS.length + 1);
  });

  it('drops the trend of a scope whose query over synced data finds no spend', async () => {
    await seedTrends(dir);
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine);

    await store.recompute(deps, { only: 'manual' });

    expect(store.getStatus().state).toBe('idle');
    const detail = await store.getDetail(deps, 'manual');
    expect(detail?.dailyHistory).toEqual([]);
    expect(detail?.snapshots).toEqual([]);
  });

  it('snapshots no discovered baseline from stale history when discovery finds no grain', async () => {
    // An override naming a dimension that isn't enabled resolves to no grain.
    const seeded = await seedTrends(dir, { grainDimensions: ['region'] });
    engine.dailyCosts = () => [{ date: '2026-03-01', group_name: 'x', cost: 20 }];
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine);

    await store.recompute(deps);

    expect(store.getStatus().state).toBe('idle');
    await expectSeeded(store, deps, seeded, 'untouched');
    // The one the user noted is refreshed by its own query instead.
    const noted = await store.getDetail(deps, 'noted');
    expect(noted?.dailyHistory).toEqual([{ date: '2026-03-01', cost: 20 }]);
    expect(noted?.snapshots.map(s => String(s.date)).at(-1)).toBe('2026-03-04');
  });

  it('keeps and refreshes a user-edited discovered baseline that fell under the auto-ignore threshold', async () => {
    const seeded = await seedTrends(dir);
    // S3 fell to $50 over the year: the daily discovery query no longer fetches it.
    engine.totals = [{ account_id: '111', service: 'S3', total: 50 }, { account_id: '222', service: 'Lambda', total: 5000 }];
    engine.daily = { rows: [{ date: '2026-03-01', account_id: '222', service: 'Lambda', cost: 14 }] };
    engine.dailyCosts = (params) => (params.includes('S3') ? [{ date: '2026-03-01', group_name: '111', cost: 0.1 }] : []);
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine);

    await store.recompute(deps);

    const noted = await store.getDetail(deps, 'noted');
    expect(noted?.record.triageStatus).toBe('ignored');
    expect(noted?.dailyHistory).toEqual([{ date: '2026-03-01', cost: 0.1 }]);
    const seededSnapshots = seededPart(seeded, 'snapshots', 'noted');
    expect(noted?.snapshots.slice(0, 3)).toEqual(seededSnapshots);
    expect(noted?.snapshots.map(s => String(s.date)).at(-1)).toBe('2026-03-04');
  });

  it('gives discovered baselines the cost basis their queries ran with', async () => {
    let reads = 0;
    // The user saves a new cost scope while discovery runs.
    const deps = makeDeps(dir, engine, {
      getCostScope: () => Promise.resolve(reads++ === 0 ? COST_SCOPE : { costMetric: 'effective', rules: [], lagDays: 9 }),
    });
    engine.totals = [{ account_id: '111', service: 'EC2', total: 5000 }];
    const store = new BaselineStore(dir, clock);

    await store.recompute(deps);

    const [record] = (await store.list(deps, {})).items;
    expect(record?.spec.basis).toEqual({ costMetric: 'billed', rules: [], lagDays: 2 });
  });

  it("computes each baseline's snapshot with the edits the user made while the run was going", async () => {
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine);
    const first = await store.create(deps, { scope: filterScope({ service: ['svc-a'] }) });
    const second = await store.create(deps, { scope: filterScope({ service: ['svc-b'] }) });
    const days = series(40, '2026-03-01', () => 10);
    engine.dailyCosts = async (params) => {
      if (params.includes('svc-a')) {
        // One edit lands while the baseline's own query runs, one before the
        // next baseline's starts.
        await store.update(deps, first.spec.id, { manualBand: { mode: 'absolute', lower: 3, upper: 4 } });
        await store.update(deps, second.spec.id, { manualBand: { mode: 'absolute', lower: 1, upper: 2 } });
      }
      return days.map(d => ({ ...d, group_name: 'x' }));
    };

    await store.recompute(deps);

    expect(store.getStatus().state).toBe('idle');
    const last = (await store.getSnapshots(deps, second.spec.id)).at(-1);
    expect(last).toMatchObject({ date: '2026-03-04', lower: 1, upper: 2 });
    expect((await store.getSnapshots(deps, first.spec.id)).at(-1)).toMatchObject({ date: '2026-03-04', lower: 3, upper: 4 });
  });
});

describe('BaselineStore — rollup routing', () => {
  const ORG_ACCOUNTS = JSON.stringify({ accounts: [{ id: '111', ouPath: 'Engineering', tags: {} }] });
  const ROLLUP = "read_parquet(['/data/aws-main/rollup/daily-2026-03/rollup.parquet'])";
  const signatureFor = (orgJson: string, providerType: ProviderType = 'aws'): string =>
    computeShapeSignature({ providerType, dimensions: DIMS, costMetric: 'billed', rules: [], orgAccountsDigest: computeOrgAccountsDigest(orgJson) });

  it('routes discovery and drift through the rollup built for the same basis and org accounts', async () => {
    const dir = await newStateDir();
    await writeFile(join(dir, 'org-accounts.json'), ORG_ACCOUNTS);
    const engine = new FakeEngine();
    engine.totals = [{ account_id: '111', service: 'EC2', total: 5000 }];
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine, { rollupStore: { getBuiltSignature: () => signatureFor(ORG_ACCOUNTS), resolveSource: () => ROLLUP } });

    await store.recompute(deps);

    expect(engine.callsOf('probe').map(c => c.materialized)).toEqual([false]);
    for (const c of [...engine.callsOf('totals'), ...engine.callsOf('discovery')]) {
      expect(c.materialized).toBe(true);
      expect(c.sql).toContain(ROLLUP);
    }

    const [record] = (await store.list(deps, {})).items;
    if (record === undefined) throw new Error('expected one discovered baseline');
    await store.getDrift(deps, record.spec.id, 'account_id');
    expect(engine.callsOf('dailyCosts').map(c => c.materialized)).toEqual([true, true]);
  });

  it('reads raw data when the rollup was built for a different org-accounts list', async () => {
    const dir = await newStateDir();
    await writeFile(join(dir, 'org-accounts.json'), ORG_ACCOUNTS);
    const engine = new FakeEngine();
    engine.totals = [{ account_id: '111', service: 'EC2', total: 5000 }];
    const store = new BaselineStore(dir, clock);
    // Built before any org sync: the digest of the absent file.
    const deps = makeDeps(dir, engine, { rollupStore: { getBuiltSignature: () => signatureFor(''), resolveSource: () => ROLLUP } });

    await store.recompute(deps);

    expect(engine.callsOf('totals').map(c => c.materialized)).toEqual([false]);
    expect(engine.callsOf('totals')[0]?.sql).not.toContain(ROLLUP);
  });

  it("signs a GCP estate's rollup as GCP's: matched, it is read; signed as AWS, it is not", async () => {
    // The GCP projection reads Region and Pricing Category differently, so an
    // AWS-signed rollup does not hold what a raw GCP query returns.
    const gcp: readonly ProviderSourceSpec[] = [{ name: PROVIDER, type: 'gcp', availablePeriods: ['2025-12', '2026-01', '2026-02', '2026-03'] }];
    const cases: readonly (readonly [ProviderType, boolean])[] = [['gcp', true], ['aws', false]];
    for (const [built, materialized] of cases) {
      const dir = await newStateDir();
      const engine = new FakeEngine();
      engine.totals = [{ account_id: '111', service: 'EC2', total: 5000 }];
      const store = new BaselineStore(dir, clock);
      const deps = makeDeps(dir, engine, {
        getQueryProviders: () => Promise.resolve(gcp),
        rollupStore: { getBuiltSignature: () => signatureFor('', built), resolveSource: () => ROLLUP },
      });

      await store.recompute(deps);

      expect(engine.callsOf('totals').map(c => c.materialized), built).toEqual([materialized]);
    }
  });

  it('reads raw data for a multi-provider estate, since the rollup holds only the first provider', async () => {
    const dir = await newStateDir();
    const engine = new FakeEngine();
    engine.totals = [{ account_id: '111', service: 'EC2', total: 5000 }];
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, engine, {
      getQueryProviders: () => Promise.resolve([...SYNCED, { name: asProviderName('aws-second'), type: 'aws', availablePeriods: ['2026-02'] }]),
      rollupStore: { getBuiltSignature: () => signatureFor(''), resolveSource: () => ROLLUP },
    });

    await store.recompute(deps);

    expect(engine.callsOf('totals').map(c => c.materialized)).toEqual([false]);
  });
});

describe('BaselineStore — getDrift', () => {
  it('returns no drift rows without a provider or without synced data in the window', async () => {
    const dir = await newStateDir();
    const engine = new FakeEngine();
    const store = new BaselineStore(dir, clock);
    const created = await store.create(makeDeps(dir, engine), { scope: filterScope({ service: ['EC2'] }) });
    const before = engine.calls.length;

    const noProvider = makeDeps(dir, engine, { getQueryProviders: () => Promise.resolve([]) });
    await expect(store.getDrift(noProvider, created.spec.id, 'account_id')).resolves.toEqual([]);
    const stale = makeDeps(dir, engine, { getQueryProviders: () => Promise.resolve([{ name: PROVIDER, type: 'aws', availablePeriods: ['2020-01'] }]) });
    await expect(store.getDrift(stale, created.spec.id, 'account_id')).resolves.toEqual([]);
    expect(engine.calls).toHaveLength(before);
  });

  it('returns no drift rows when the two windows read different providers', async () => {
    const dir = await newStateDir();
    const engine = new FakeEngine();
    engine.dailyCosts = () => [{ date: '2025-06-15', group_name: '111', cost: 365 }];
    const store = new BaselineStore(dir, clock);
    const created = await store.create(makeDeps(dir, engine), { scope: filterScope({ service: ['EC2'] }) });
    const second = asProviderName('aws-second');
    // Sync stopped in mid-2025 (for every provider, then for one of two): the
    // band window reads data the trailing one can't, which would read as every
    // child's spend dropping.
    const cases: readonly (readonly ProviderSourceSpec[])[] = [
      [{ name: PROVIDER, type: 'aws', availablePeriods: ['2025-06'] }],
      [...SYNCED, { name: second, type: 'aws', availablePeriods: ['2025-06'] }],
    ];
    for (const providers of cases) {
      const deps = makeDeps(dir, engine, { getQueryProviders: () => Promise.resolve(providers) });
      await expect(store.getDrift(deps, created.spec.id, 'account_id')).resolves.toEqual([]);
    }
  });

  it('shows a child that spent only in the band window as a full drop, under the default lag', async () => {
    const dir = await newStateDir();
    const engine = new FakeEngine();
    engine.dailyCosts = (params) => (params.includes(TRAILING_START)
      ? [{ date: '2026-03-01', group_name: '111', cost: 300 }]
      : [{ date: '2026-01-15', group_name: '111', cost: 3650 }, { date: '2025-06-01', group_name: '222', cost: 730 }]);
    const store = new BaselineStore(dir, clock);
    // A basis snapshotted from a scope with no explicit lag falls back to two days.
    const deps = makeDeps(dir, engine, { getCostScope: () => Promise.resolve({ costMetric: 'billed', rules: [] }) });
    const created = await store.create(deps, { scope: filterScope({ service: ['EC2'] }) });
    expect('lagDays' in created.spec.basis).toBe(false);

    const drift = await store.getDrift(deps, created.spec.id, 'account_id');

    expect(drift).toEqual([
      { child: '222', bandWindowCost: 2, currentCost: 0, delta: -2 },
      { child: '111', bandWindowCost: 10, currentCost: 10, delta: 0 },
    ]);
    expect(engine.callsOf('dailyCosts').slice(-2).map(c => c.params.filter(p => typeof p === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p))))
      .toEqual([[TRAILING_START, QUERY_END], [BAND_START, QUERY_END]]);
  });
});

describe('BaselineStore — config file', () => {
  it('keeps an explicitly saved config even when it matches the defaults', async () => {
    const dir = await newStateDir();
    const store = new BaselineStore(dir, clock);
    const deps = makeDeps(dir, new FakeEngine());
    const config: BaselinesDiscoveryConfig = store.effectiveConfig();

    await expect(store.setConfig(deps, config)).resolves.toEqual({ config, isCustom: true });
    await expect(store.resetConfig(deps)).resolves.toEqual({ config, isCustom: false });
  });
});
