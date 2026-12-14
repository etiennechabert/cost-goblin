import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DuckDBInstance } from '@duckdb/node-api';
import { join } from 'node:path';
import { buildSource } from '../query/builder.js';
import type { DimensionsConfig, ProviderType } from '../types/config.js';
import { asDimensionId, asProviderName, tagSqlColumn } from '../types/branded.js';
import { FIXTURE_GCP_PROVIDER_NAME, FIXTURE_PROVIDER_NAME } from '../__fixtures__/layout.js';

/**
 * The committed fixture tree gained a second provider so the mixed-workspace
 * e2e has something to query. This suite is that e2e's premise, checked in the
 * fast layer: if `gcp-main/` is not genuinely GCP-shaped, the e2e proves
 * nothing — it would just be two AWS branches under different names.
 *
 * The fixture is written by the real canonicalizer at global setup, so what is
 * asserted here is the post-sync layout an actual GCP provider produces.
 */

type Conn = Awaited<ReturnType<Awaited<ReturnType<typeof DuckDBInstance.create>>['connect']>>;

const DATA_DIR = join(import.meta.dirname, '..', '__fixtures__', 'synthetic');
const GCP_PARQUET = join(DATA_DIR, FIXTURE_GCP_PROVIDER_NAME, 'raw', 'daily-2026-01', 'part-0.parquet');

const dimensions: DimensionsConfig = {
  builtIn: [
    { name: asDimensionId('provider'), label: 'Provider', field: 'provider' },
    { name: asDimensionId('service'), label: 'Service', field: 'service' },
    { name: asDimensionId('account'), label: 'Account', field: 'account_id' },
  ],
  tags: [{ label: 'Team', tagName: 'team' }],
};

let conn: Conn;
let ownedInstance: DuckDBInstance | null = null;

async function rowsOf(sql: string): Promise<Record<string, unknown>[]> {
  const result = await conn.run(sql);
  return result.getRowObjects();
}

beforeAll(async () => {
  const instance = await DuckDBInstance.create();
  ownedInstance = instance;
  conn = await instance.connect();
  await conn.run(`SET TimeZone='Europe/Berlin'`);
});

afterAll(() => {
  conn.disconnectSync();
  ownedInstance?.closeSync();
  ownedInstance = null;
});

describe('the gcp-main fixture is genuinely GCP-shaped', () => {
  it('carries MAP tags and DOUBLE costs, as the query layer requires', async () => {
    const types = new Map(
      (await rowsOf(`DESCRIBE SELECT * FROM read_parquet('${GCP_PARQUET}')`))
        .map(r => [String(r['column_name']), String(r['column_type'])]),
    );
    expect(types.get('Tags')).toBe('MAP(VARCHAR, VARCHAR)');
    expect(types.get('BilledCost')).toBe('DOUBLE');
    // Naive, not tz-aware: `::DATE` resolves in the session timezone, so a
    // TIMESTAMP WITH TIME ZONE here would bucket rows into the wrong day
    // anywhere east of UTC.
    expect(types.get('ChargePeriodStart')).toBe('TIMESTAMP');
  });

  it('materializes the columns GCP does not deliver, rather than omitting them', async () => {
    // A column absent from every file on one branch is a binder error at query
    // time, not a NULL fill — so the canonicalizer has to synthesize them.
    const names = new Set(
      (await rowsOf(`DESCRIBE SELECT * FROM read_parquet('${GCP_PARQUET}')`))
        .map(r => String(r['column_name'])),
    );
    for (const col of ['ServiceCategory', 'CommitmentDiscountStatus', 'x_ServiceCode', 'x_Operation', 'SkuMeter']) {
      expect(names.has(col), col).toBe(true);
    }
  });

  it('holds GCP service names and project-shaped accounts, not the AWS ones', async () => {
    const rows = await rowsOf(`SELECT DISTINCT ServiceName FROM read_parquet('${GCP_PARQUET}') ORDER BY 1`);
    const services = rows.map(r => String(r['ServiceName']));
    expect(services).toContain('Compute Engine');
    expect(services.some(s => s.startsWith('Amazon'))).toBe(false);

    const accounts = await rowsOf(`SELECT DISTINCT SubAccountId FROM read_parquet('${GCP_PARQUET}')`);
    expect(accounts.every(r => String(r['SubAccountId']).startsWith('proj-'))).toBe(true);
  });
});

function fixtureType(name: string): ProviderType {
  return name === FIXTURE_GCP_PROVIDER_NAME ? 'gcp' : 'aws';
}

describe('the fixture tree serves the GCP source beside the AWS one', () => {
  function source(name: string): string {
    return buildSource({
      dataDir: DATA_DIR,
      tier: 'daily',
      dimensions,
      provider: { name: asProviderName(name), type: fixtureType(name), periods: ['2026-01', '2026-02'] },
      costMetric: 'billed',
    });
  }

  it('reads each source\'s own tree only', async () => {
    // The dozen suites asserting exact totals read aws-main, and buildSource
    // globs the source's own tree — so gcp-main in the tree must not move a
    // single one of those numbers.
    for (const name of [FIXTURE_PROVIDER_NAME, FIXTURE_GCP_PROVIDER_NAME]) {
      const rows = await rowsOf(`SELECT provider, COUNT(*) AS n FROM ${source(name)} GROUP BY provider`);
      expect(rows.map(r => String(r['provider']))).toEqual([name]);
      expect(Number(rows[0]?.['n'])).toBeGreaterThan(0);
    }
  });

  it('shares tag values across the two trees', async () => {
    // Derived from the same synthetic rows on purpose: the GCP tree's tags
    // must read through its own projection as the AWS tree's do.
    const team = tagSqlColumn({ tagName: 'team' });
    const teams = async (name: string): Promise<unknown[]> => (await rowsOf(`SELECT DISTINCT ${team} AS team
      FROM ${source(name)}
      WHERE ${team} IS NOT NULL AND ${team} <> ''
      ORDER BY 1`)).map(r => r['team']);
    const aws = await teams(FIXTURE_PROVIDER_NAME);
    expect(aws.length).toBeGreaterThan(0);
    expect(await teams(FIXTURE_GCP_PROVIDER_NAME)).toEqual(aws);
  });
});
