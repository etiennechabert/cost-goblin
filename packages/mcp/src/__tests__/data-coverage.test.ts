import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asProviderName, asBucketPath, SeveralSourcesError } from '@costgoblin/core';
import type { CostGoblinConfig } from '@costgoblin/core';
import type { McpContext, RawRow } from '../context.js';
import { computeDataCoverage } from '../tools/tool-helpers.js';

/** The coverage banner describes the data the query tools read: the
 *  workspace's one source. */

let dataDir: string;

async function writeMonth(provider: string, month: string): Promise<void> {
  const dir = join(dataDir, provider, 'raw', `daily-${month}`);
  await mkdir(dir, { recursive: true });
  // listLocalMonths only requires a .parquet file to exist, not to be valid —
  // latestDay comes from the stubbed runQuery below, so no real Parquet needed.
  await writeFile(join(dir, 'data.parquet'), '');
}

const AWS_PROVIDER = {
  name: asProviderName('aws'), type: 'aws' as const, credentialsProfile: 'default',
  sync: { daily: { bucket: asBucketPath('s3://b/d'), retentionDays: 90 }, intervalMinutes: 60 },
};
const GCP_PROVIDER = {
  name: asProviderName('gcp'), type: 'gcp' as const,
  sync: { daily: { bucket: asBucketPath('gs://b/d'), retentionDays: 90 }, costOptimization: undefined, intervalMinutes: 60 },
};

function configOf(...providers: CostGoblinConfig['providers']): CostGoblinConfig {
  return { providers, defaults: { periodDays: 30, costMetric: 'effective', lagDays: 2 } };
}

function ctxWith(config: CostGoblinConfig, latestDay: string | null): McpContext {
  const stub = (): never => { throw new Error('not used by computeDataCoverage'); };
  return {
    dataDir,
    stateDir: dataDir,
    runQuery: (): Promise<RawRow[]> => Promise.resolve(latestDay === null ? [] : [{ d: latestDay }]),
    runPreparedQuery: stub,
    getConfig: () => Promise.resolve(config),
    getDimensions: stub,
    getQueryDimensions: stub,
    getCostScope: stub,
    getAccountMap: stub,
    getAccountReverseMap: stub,
    getOrgAccountsPath: stub,
    materializedBase: { getSource: () => undefined },
    warmup: () => Promise.resolve(),
    now: () => Date.now(),
  };
}

describe('computeDataCoverage', () => {
  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'cg-mcp-coverage-'));
    await writeMonth('aws', '2026-05');
    await writeMonth('gcp', '2026-06');
    await writeMonth('gcp', '2026-07');
    await writeMonth('gcp', '2026-09');
  });

  afterAll(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('reports the source\'s months, its gaps and its latest day', async () => {
    const coverage = await computeDataCoverage(ctxWith(configOf(GCP_PROVIDER), '2026-09-10'));
    expect(coverage.availableMonths).toEqual(['2026-06', '2026-07', '2026-09']);
    expect(coverage.earliestDay).toBe('2026-06-01');
    expect(coverage.latestDay).toBe('2026-09-10');
    expect(coverage.missingPeriods).toEqual(['2026-08']);
  });

  it('refuses a workspace that lists several sources, saying why', async () => {
    const coverage = computeDataCoverage(ctxWith(configOf(AWS_PROVIDER, GCP_PROVIDER), '2026-07-15'));
    await expect(coverage).rejects.toThrow(SeveralSourcesError);
    await expect(coverage).rejects.toThrow('(aws, gcp)');
  });

  it('keeps the refusal of a host whose config read refuses several sources', async () => {
    const ctx: McpContext = {
      ...ctxWith(configOf(GCP_PROVIDER), null),
      getConfig: () => Promise.reject(new SeveralSourcesError(['aws', 'gcp'])),
    };
    await expect(computeDataCoverage(ctx)).rejects.toThrow(SeveralSourcesError);
  });
});

describe('computeDataCoverage — quoted data dir', () => {
  let quotedDir: string;

  beforeAll(async () => {
    // A profile path like C:\Users\o'brien: the apostrophe must be escaped in
    // the read_parquet literal or DuckDB fails to parse the MAX() probe.
    quotedDir = await mkdtemp(join(tmpdir(), "cg-mcp-o'brien-"));
    await mkdir(join(quotedDir, 'aws', 'raw', 'daily-2026-07'), { recursive: true });
    await writeFile(join(quotedDir, 'aws', 'raw', 'daily-2026-07', 'data.parquet'), '');
  });

  afterAll(async () => {
    await rm(quotedDir, { recursive: true, force: true });
  });

  it('escapes the apostrophe in the SQL it sends to runQuery', async () => {
    const seen: string[] = [];
    const base = ctxWith(configOf(AWS_PROVIDER), null);
    const ctx: McpContext = {
      ...base,
      dataDir: quotedDir,
      runQuery: (sql: string): Promise<RawRow[]> => {
        seen.push(sql);
        return Promise.resolve([{ d: '2026-07-15' }]);
      },
    };
    const coverage = await computeDataCoverage(ctx);
    expect(coverage.latestDay).toBe('2026-07-15');
    expect(seen).toHaveLength(1);
    const escaped = `'${quotedDir.replaceAll("'", "''")}/aws/raw/daily-2026-07/*.parquet'`;
    expect(seen[0]).toContain(escaped);
  });
});
