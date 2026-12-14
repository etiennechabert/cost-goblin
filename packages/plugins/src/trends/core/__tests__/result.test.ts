import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DuckDBInstance } from '@duckdb/node-api';
import type { DuckDBConnection } from '@duckdb/node-api';
import { asDateString, asDimensionId, asDollars, asEntityRef, asProviderName, buildTrendQuery } from '@costgoblin/core';
import type { DimensionsConfig, TrendResult, TrendRow } from '@costgoblin/core';
import { FIXTURE_PROVIDER_NAME, runPreparedValues, SYNTHETIC_DIR } from '@costgoblin/core/testing';
import { buildTrendResult, mergeTrendRowsByEntity } from '../index.js';

const FIXTURE_PROVIDER = asProviderName(FIXTURE_PROVIDER_NAME);

const dimensions: DimensionsConfig = {
  builtIn: [{ name: asDimensionId('charge_category'), label: 'Charge Category', field: 'charge_category' }],
  tags: [],
};

function trendRow(entity: string, currentCost: number, previousCost: number, percentChange: number): TrendRow {
  return {
    entity: asEntityRef(entity),
    currentCost: asDollars(currentCost),
    previousCost: asDollars(previousCost),
    delta: asDollars(currentCost - previousCost),
    percentChange,
  };
}

function find(rows: readonly TrendRow[], entity: string): TrendRow | undefined {
  return rows.find(r => r.entity === entity);
}

describe('buildTrendResult', () => {
  let db: DuckDBInstance;
  let conn: DuckDBConnection;

  beforeAll(async () => {
    db = await DuckDBInstance.create();
    conn = await db.connect();
  });

  afterAll(() => {
    conn.disconnectSync();
    db.closeSync();
  });

  /** The trend rows DuckDB returns by charge category for 1–2 Feb 2026: the
   *  monthly Tax charge and EC2 credit land on the 1st, so neither has any
   *  cost in the previous period (30–31 Jan). */
  async function newSpendWindow(deltaThreshold: number, percentThreshold: number): Promise<TrendResult> {
    const { sql, params } = buildTrendQuery(
      {
        groupBy: asDimensionId('charge_category'),
        dateRange: { start: asDateString('2026-02-01'), end: asDateString('2026-02-02') },
        filters: {},
        deltaThreshold: asDollars(deltaThreshold),
        percentThreshold,
      },
      { dataDir: SYNTHETIC_DIR, dimensions, providers: [{ name: FIXTURE_PROVIDER, type: 'aws', availablePeriods: ['2026-01', '2026-02'] }] },
    );
    return buildTrendResult(await runPreparedValues(conn, sql, params), deltaThreshold, percentThreshold);
  }

  it('reports spend and credits new this period when a percent threshold is set', async () => {
    const result = await newSpendWindow(1, 5);
    expect(find(result.increases, 'Tax')).toMatchObject({ previousCost: 0, delta: 250, percentChange: 100 });
    expect(find(result.savings, 'Credit')).toMatchObject({ previousCost: 0, delta: -75, percentChange: -100 });
    expect(result.totalIncrease).toBeGreaterThanOrEqual(250);
    expect(result.totalSavings).toBe(75);
  });

  it('keeps them above any percent threshold, still applying it to entities with previous cost', async () => {
    const result = await newSpendWindow(1, 500);
    // Usage grew ~10%: below 500% and dropped. Tax and Credit are new.
    expect(result.increases.map(r => r.entity)).toEqual(['Tax']);
    expect(result.savings.map(r => r.entity)).toEqual(['Credit']);
  });

  it('does not report an entity with no cost in either period as new', async () => {
    // Purchase lines carry no effective cost in either period: a 0% change.
    const result = await newSpendWindow(0, 5);
    expect(find([...result.increases, ...result.savings], 'Purchase')).toBeUndefined();
  });
});

describe('mergeTrendRowsByEntity', () => {
  it('signs the ±100% of a merged entity new this period like its change', () => {
    const [credit] = mergeTrendRowsByEntity([trendRow('Prod', -75, 0, -100)]);
    expect(credit?.percentChange).toBe(-100);
    const [spend] = mergeTrendRowsByEntity([trendRow('Prod', 250, 0, 100)]);
    expect(spend?.percentChange).toBe(100);
  });
});

// The rows a trend result is folded from, before any DuckDB.

function shapedRow(entity: string, currentCost: number, previousCost: number): TrendRow {
  return {
    entity: asEntityRef(entity),
    currentCost: asDollars(currentCost),
    previousCost: asDollars(previousCost),
    delta: asDollars(currentCost - previousCost),
    percentChange: 0,
  };
}

describe('mergeTrendRowsByEntity', () => {
  it('recomputes percentChange against the merged previous total instead of averaging percentages', () => {
    const [merged] = mergeTrendRowsByEntity([shapedRow('team-a', 110, 100), shapedRow('team-a', 30, 10)]);
    expect(merged?.currentCost).toBe(140);
    expect(merged?.previousCost).toBe(110);
    expect(merged?.delta).toBe(30);
    expect(merged?.percentChange).toBeCloseTo((30 / 110) * 100, 10);
  });

  it('reads a brand-new spend as +100% and an all-zero entity as 0%', () => {
    const rows = mergeTrendRowsByEntity([shapedRow('new', 50, 0), shapedRow('idle', 0, 0)]);
    expect(rows.find(r => r.entity === 'new')?.percentChange).toBe(100);
    expect(rows.find(r => r.entity === 'idle')?.percentChange).toBe(0);
  });

  it('orders by absolute delta so the largest saving can outrank a smaller increase', () => {
    const rows = mergeTrendRowsByEntity([shapedRow('up', 120, 100), shapedRow('down', 20, 100), shapedRow('flat', 5, 5)]);
    expect(rows.map(r => r.entity)).toEqual(['down', 'up', 'flat']);
  });
});

describe('buildTrendResult', () => {
  const rows = [
    { entity: 'grew', current_cost: 300, previous_cost: 100, delta: 200, percent_change: 200 },
    { entity: 'shrank', current_cost: 50, previous_cost: 150, delta: -100, percent_change: -66.7 },
    { entity: 'tiny-delta', current_cost: 101, previous_cost: 100, delta: 1, percent_change: 1 },
    { entity: 'tiny-percent', current_cost: 10_050, previous_cost: 10_000, delta: 50, percent_change: 0.5 },
  ];

  it('splits rows past both thresholds into increases and savings, totalling each side', () => {
    const result = buildTrendResult(rows, 10, 5);
    expect(result.increases.map(r => r.entity)).toEqual(['grew']);
    expect(result.savings.map(r => r.entity)).toEqual(['shrank']);
    expect(result.totalIncrease).toBe(200);
    expect(result.totalSavings).toBe(100);
    expect(result.savings[0]).toEqual({
      entity: asEntityRef('shrank'),
      currentCost: asDollars(50),
      previousCost: asDollars(150),
      delta: asDollars(-100),
      percentChange: -66.7,
    });
  });

  it('keeps every row when both thresholds are zero', () => {
    const result = buildTrendResult(rows, 0, 0);
    expect(result.increases).toHaveLength(3);
    expect(result.savings).toHaveLength(1);
    expect(result.totalIncrease).toBe(251);
  });
});
