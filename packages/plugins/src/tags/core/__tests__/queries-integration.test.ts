import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DuckDBInstance } from '@duckdb/node-api';
import type { DuckDBConnection } from '@duckdb/node-api';
import { asDateString, asDimensionId, asDollars, asProviderName } from '@costgoblin/core';
import type { DimensionsConfig } from '@costgoblin/core';
import { FIXTURE_PROVIDER_NAME, queryAll, substituteParams, SYNTHETIC_DIR } from '@costgoblin/core/testing';
import type { Row } from '@costgoblin/core/testing';
import { buildMissingTagsQuery, buildNonResourceCostQuery } from '../index.js';

// The missing-tags and non-resource queries run against the synthetic
// Parquet tree.

const PROVIDER = asProviderName(FIXTURE_PROVIDER_NAME);

const dimensions: DimensionsConfig = {
  builtIn: [
    { name: asDimensionId('account_id'), label: 'Account', field: 'account_id', displayField: 'account_name' },
    { name: asDimensionId('service'), label: 'Service', field: 'service' },
  ],
  tags: [{ tagName: 'team', label: 'Team', concept: 'owner', normalize: 'lowercase-kebab' }],
};

function queryAllPrepared(conn: DuckDBConnection, sql: string, params: readonly unknown[]): Promise<Row[]> {
  return queryAll(conn, substituteParams(sql, params));
}

describe('missing-tags queries on the synthetic data', () => {
  let db: Awaited<ReturnType<typeof DuckDBInstance.create>>;
  let conn: DuckDBConnection;

  beforeAll(async () => {
    db = await DuckDBInstance.create();
    conn = await db.connect();
  });

  afterAll(() => {
    conn.closeSync();
    db.closeSync();
  });

  it('queries missing tags', async () => {
    const result = buildMissingTagsQuery(
      {
        dateRange: { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') },
        filters: {},
        minCost: asDollars(0),
        tagDimension: asDimensionId('tag_team'),
      },
      { dataDir: SYNTHETIC_DIR, dimensions, providers: [{ name: PROVIDER, type: 'aws' }] },
    );
    const rows = await queryAllPrepared(conn, result.sql, result.params);
    expect(rows.length).toBeGreaterThan(0);
    const firstRow = rows[0];
    expect(firstRow?.['service']).toBeDefined();
    expect(Number(firstRow?.['cost'])).toBeGreaterThanOrEqual(0);
  });


  it('classifies missing tags into actionable vs likely-untaggable buckets', async () => {
    const result = buildMissingTagsQuery(
      {
        dateRange: { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') },
        filters: {},
        minCost: asDollars(0),
        tagDimension: asDimensionId('tag_team'),
      },
      { dataDir: SYNTHETIC_DIR, dimensions, providers: [{ name: PROVIDER, type: 'aws' }] },
    );
    const rows = await queryAllPrepared(conn, result.sql, result.params);
    expect(rows.length).toBeGreaterThan(0);

    // Every row carries a bucket and a tagged_ratio.
    for (const row of rows) {
      const bucket = String(row['bucket']);
      expect(['actionable', 'likely-untaggable']).toContain(bucket);
      const ratio = Number(row['tagged_ratio']);
      expect(ratio).toBeGreaterThanOrEqual(0);
      expect(ratio).toBeLessThanOrEqual(1);
      // Invariant: actionable iff ratio > 0.
      if (bucket === 'actionable') {
        expect(ratio).toBeGreaterThan(0);
      } else {
        expect(ratio).toBe(0);
      }
    }
  });


  it('non-resource cost query returns rows for non-Usage charge categories', async () => {
    const result = buildNonResourceCostQuery(
      {
        dateRange: { start: asDateString('2026-01-01'), end: asDateString('2026-01-31') },
        filters: {},
        minCost: asDollars(0),
        tagDimension: asDimensionId('tag_team'),
      },
      { dataDir: SYNTHETIC_DIR, dimensions, providers: [{ name: PROVIDER, type: 'aws' }] },
    );
    const rows = await queryAllPrepared(conn, result.sql, result.params);
    // FOCUS fixtures guarantee non-resource charges in-window: a month-span
    // Tax row and marketplace Usage rows with an empty resource_id. (Purchase
    // has effective cost 0 and Credit is negative — both drop via HAVING.)
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(typeof row['service']).toBe('string');
      expect(typeof row['charge_category']).toBe('string');
      expect(Number(row['cost'])).toBeGreaterThan(0);
    }
  });

});
