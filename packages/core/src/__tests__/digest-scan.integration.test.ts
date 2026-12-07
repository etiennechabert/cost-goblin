import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DuckDBInstance } from '@duckdb/node-api';
import type { DuckDBConnection } from '@duckdb/node-api';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDailyCostsQuery,
  buildDigestScanQuery,
  digestScanColumn,
  MAX_DIGEST_SCAN_DIMENSIONS,
} from '../query/builder.js';
import type { QueryContextOptions } from '../query/builder.js';
import { FIXTURE_PROVIDER_NAME } from '../__fixtures__/layout.js';
import { asDateString, asDimensionId, asProviderName } from '../types/branded.js';
import type { DimensionsConfig } from '../types/config.js';
import type { DateRange } from '../types/query.js';
import { runPrepared } from './helpers/duckdb-rows.js';
import type { Row } from './helpers/duckdb-rows.js';

/**
 * The digest scan over the synthetic daily tier: one pass that must hand back,
 * for each dimension, what a daily-costs query grouped by that dimension
 * returns, plus the per-day totals.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const SYNTHETIC_DIR = join(__dirname, '..', '__fixtures__', 'synthetic');

const service = asDimensionId('service');
const account = asDimensionId('account_id');
const team = asDimensionId('tag_team');
const dimensions: DimensionsConfig = {
  builtIn: [
    { name: account, label: 'Account', field: 'account_id' },
    { name: service, label: 'Service', field: 'service' },
  ],
  tags: [{ tagName: 'team', label: 'Team' }],
};
const opts: QueryContextOptions = {
  dataDir: SYNTHETIC_DIR,
  dimensions,
  providers: [{ name: asProviderName(FIXTURE_PROVIDER_NAME), type: 'aws' }],
};
const RANGE: DateRange = { start: asDateString('2026-01-01'), end: asDateString('2026-02-28') };
const DIMS = [service, account, team];

/** `date|value` → cost, for the rows of one dimension of a scan. */
function scanSeries(rows: readonly Row[], index: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of rows) {
    const value = row[digestScanColumn(index)];
    if (typeof value === 'string') out.set(`${String(row['date'])}|${value}`, Number(row['cost']));
  }
  return out;
}

function isTotalRow(row: Row): boolean {
  return DIMS.every((_, i) => row[digestScanColumn(i)] === null);
}

describe('digest scan query', () => {
  let db: DuckDBInstance;
  let conn: DuckDBConnection;

  beforeAll(async () => {
    db = await DuckDBInstance.create();
    conn = await db.connect();
  });

  afterAll(() => {
    conn.closeSync();
    db.closeSync();
  });

  async function scan(minEntityTotal: number, minEntityShare = 0): Promise<Row[]> {
    const q = buildDigestScanQuery({ dateRange: RANGE, dimensionIds: DIMS, minEntityTotal, minEntityShare }, opts);
    return runPrepared(conn, q.sql, q.params);
  }

  it('returns each dimension as its own daily-costs query does', async () => {
    const rows = await scan(0);
    for (const [index, groupBy] of DIMS.entries()) {
      const q = buildDailyCostsQuery({ groupBy, dateRange: RANGE, filters: {} }, opts);
      const daily = await runPrepared(conn, q.sql, q.params);
      const series = scanSeries(rows, index);
      expect(series.size).toBe(daily.length);
      expect(daily.length).toBeGreaterThan(0);
      for (const row of daily) {
        // buildDailyCostsQuery leaves a missing tag NULL; the scan files it
        // under '' like the cost and trend queries.
        const key = `${String(row['date'])}|${typeof row['group_name'] === 'string' ? row['group_name'] : ''}`;
        expect(series.get(key)).toBeCloseTo(Number(row['cost']), 6);
      }
    }
  });

  it('carries one total row per day, equal to any dimension summed', async () => {
    const rows = await scan(0);
    const totals = rows.filter(isTotalRow);
    expect(totals.map((r) => String(r['date']))).toEqual([...new Set(rows.map((r) => String(r['date'])))].sort());
    const byDay = new Map<string, number>();
    for (const [key, cost] of scanSeries(rows, 0)) {
      const day = key.slice(0, 10);
      byDay.set(day, (byDay.get(day) ?? 0) + cost);
    }
    for (const row of totals) expect(Number(row['cost'])).toBeCloseTo(byDay.get(String(row['date'])) ?? Number.NaN, 4);
  });

  it('drops the values whose costs do not add up to the floor, never a total', async () => {
    const all = await scan(0);
    const totalOf = new Map<string, number>();
    for (const [key, cost] of scanSeries(all, 0)) {
      const value = key.slice(11);
      totalOf.set(value, (totalOf.get(value) ?? 0) + Math.abs(cost));
    }
    const sorted = [...totalOf.values()].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length / 2)] ?? 0;
    const kept = await scan(floor);
    const keptValues = new Set([...scanSeries(kept, 0).keys()].map((k) => k.slice(11)));
    expect(keptValues).toEqual(new Set([...totalOf].filter(([, total]) => total >= floor).map(([value]) => value)));
    expect(keptValues.size).toBeLessThan(totalOf.size);
    expect(kept.filter(isTotalRow)).toEqual(all.filter(isTotalRow));
  });

  it('reads the floor as a share of the median day when that is higher', async () => {
    const all = await scan(0);
    const days = all.filter(isTotalRow).map((r) => Math.abs(Number(r['cost']))).sort((a, b) => a - b);
    // 59 days: the median is the 30th.
    const medianDay = days[29] ?? 0;
    const totalOf = new Map<string, number>();
    for (const [key, cost] of scanSeries(all, 0)) {
      const value = key.slice(11);
      totalOf.set(value, (totalOf.get(value) ?? 0) + Math.abs(cost));
    }
    const kept = await scan(1, 0.5);
    const expected = [...totalOf].filter(([, total]) => total >= 0.5 * medianDay).map(([value]) => value);
    expect(new Set([...scanSeries(kept, 0).keys()].map((k) => k.slice(11)))).toEqual(new Set(expected));
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(totalOf.size);
  });

  it('returns only totals when given no dimension', async () => {
    const q = buildDigestScanQuery({ dateRange: RANGE, dimensionIds: [], minEntityTotal: 0, minEntityShare: 0 }, opts);
    const rows = await runPrepared(conn, q.sql, q.params);
    expect(rows).toHaveLength(59);
    expect(Object.keys(rows[0] ?? {})).toEqual(['date', 'cost']);
  });

  it('joins the short descriptions only when a scanned dimension reads them', async () => {
    const short = asDimensionId('short_description');
    const withShort: QueryContextOptions = {
      ...opts,
      dimensions: { ...dimensions, builtIn: [...dimensions.builtIn, { name: short, label: 'Short Description', field: 'short_description' }] },
    };
    const params = { dateRange: RANGE, minEntityTotal: 0, minEntityShare: 0 };
    // Under grouping sets DuckDB would keep the join though nothing reads it.
    expect(buildDigestScanQuery({ ...params, dimensionIds: DIMS }, withShort).sql).not.toContain('short_descriptions');
    const q = buildDigestScanQuery({ ...params, dimensionIds: [short] }, withShort);
    expect(q.sql).toContain('short_descriptions');
    const rows = await runPrepared(conn, q.sql, q.params);
    const totals = rows.filter((row) => row['d0'] === null);
    expect(totals).toHaveLength(59);
    // The dimension's days add up to the totals.
    const sum = (list: readonly Row[]): number => list.reduce((acc, row) => acc + Number(row['cost']), 0);
    expect(sum(rows.filter((row) => row['d0'] !== null))).toBeCloseTo(sum(totals), 4);
  });

  it('refuses unknown dimensions, too many of them and a floor that is no number', () => {
    const params = { dateRange: RANGE, minEntityTotal: 0, minEntityShare: 0 };
    expect(() => buildDigestScanQuery({ ...params, dimensionIds: [asDimensionId('service; DROP TABLE x')] }, opts)).toThrow('Unknown dimension');
    const tooMany = Array.from({ length: MAX_DIGEST_SCAN_DIMENSIONS + 1 }, () => service);
    expect(() => buildDigestScanQuery({ ...params, dimensionIds: tooMany }, opts)).toThrow('at most 24 dimensions');
    expect(() => buildDigestScanQuery({ ...params, dimensionIds: DIMS, minEntityTotal: Number.NaN }, opts)).toThrow('minEntityTotal');
    expect(() => buildDigestScanQuery({ ...params, dimensionIds: DIMS, minEntityShare: Number.POSITIVE_INFINITY }, opts)).toThrow('minEntityShare');
  });
});
