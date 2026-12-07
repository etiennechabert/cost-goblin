/** Layer 2: a generic FOCUS source end to end, with real DuckDB.
 *
 *  The files are the committed Azure-shaped FOCUS 1.2 sample (JSON `Tags`,
 *  DECIMAL costs, no AWS extension columns), as Parquet and as the CSV itself,
 *  laid out the way Cost Management writes an export, plus small hand-built
 *  files for the shapes the sample does not have. */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DuckDBInstance } from '@duckdb/node-api';
import type { DuckDBConnection } from '@duckdb/node-api';
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeSampleParquet } from '../__fixtures__/focus-1-2/load.js';
import { SAMPLE_BILLED_TOTAL, SAMPLE_MONTH, SAMPLE_ROW_COUNT } from '../__fixtures__/focus-1-2/samples.js';
import { logger } from '../logger/logger.js';
import { buildSource } from '../query/builder.js';
import { getDataInventory } from '../sync/data-inventory.js';
import { focusAccountNamesPath, mergeFocusAccountNames, readFocusAccountNames } from '../sync/focus-account-names.js';
import { canonicalizeFocusFiles, createOwnedConnection, FocusCanonicalizeError, GENERIC_FOCUS_DIALECT, readRows } from '../sync/focus-canonicalize.js';
import { REQUIRED_FOCUS_COLUMNS } from '../sync/focus-contract.js';
import { createFocusFolderStore, FocusFolderError, focusFolderKey, focusIndexPath, listFocusFolder, scanFocusFolder } from '../sync/focus-folder.js';
import type { FocusRowReader } from '../sync/focus-folder.js';
import { syncFocusFolderPeriods } from '../sync/focus-folder-sync.js';
import { readEtags } from '../sync/sync-utils.js';
import { asDimensionId, asProviderName, tagSqlColumn } from '../types/branded.js';
import type { DimensionsConfig } from '../types/config.js';
import { queryAll } from './helpers/duckdb-rows.js';
import type { Row } from './helpers/duckdb-rows.js';

const AZURE_CSV = join(dirname(fileURLToPath(import.meta.url)), '..', '__fixtures__', 'focus-1-2', 'samples', 'azure.csv');

let instance: DuckDBInstance;
let conn: DuckDBConnection;
let root: string;
/** The Azure sample as a native Parquet file, written once. */
let azureParquet: string;
let dirCounter = 0;

const rowsOf = (sql: string): Promise<Row[]> => queryAll(conn, sql);

/** A row reader that counts the statements it runs, by position as the sync
 *  worker's is. */
function countingReader(): { readonly read: FocusRowReader; readonly statements: string[] } {
  const statements: string[] = [];
  return {
    statements,
    read: (sql, columns) => {
      statements.push(sql);
      return readRows(conn, sql, columns.length);
    },
  };
}

const reader: FocusRowReader = (sql, columns) => readRows(conn, sql, columns.length);

async function freshDir(label: string): Promise<string> {
  dirCounter += 1;
  const dir = join(root, `${label}-${String(dirCounter)}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

async function place(source: string, ...target: string[]): Promise<string> {
  const path = join(...target);
  await mkdir(dirname(path), { recursive: true });
  await copyFile(source, path);
  return path;
}

/** A small FOCUS Parquet file from `SELECT` text. */
async function writeParquet(path: string, select: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await conn.run(`COPY (${select}) TO '${path}' (FORMAT PARQUET)`);
  return path;
}

/** One charge row with the five columns the generic dialect requires, plus
 *  whatever `extra` adds. */
function chargeRow(opts: { readonly billing?: string; readonly charge: string; readonly cost: number; readonly extra?: string }): string {
  const billing = opts.billing === undefined ? '' : `TIMESTAMP '${opts.billing}' AS BillingPeriodStart, `;
  return `SELECT ${billing}TIMESTAMP '${opts.charge}' AS ChargePeriodStart, ${String(opts.cost)}::DECIMAL(18,4) AS BilledCost, `
    + `${String(opts.cost)}::DECIMAL(18,4) AS EffectiveCost, 'Widgets' AS ServiceName, 'Usage' AS ChargeCategory${opts.extra === undefined ? '' : `, ${opts.extra}`}`;
}

async function canonicalize(files: readonly string[], format: 'parquet' | 'csv', period?: string): Promise<{ output: string; result: Awaited<ReturnType<typeof canonicalizeFocusFiles>> }> {
  const output = join(await freshDir('out'), 'part-0.parquet');
  const result = await canonicalizeFocusFiles({ files, format, outputPath: output, dialect: GENERIC_FOCUS_DIALECT, period, connection: conn });
  return { output, result };
}

async function schemaOf(path: string): Promise<Map<string, string>> {
  const rows = await rowsOf(`DESCRIBE SELECT * FROM read_parquet('${path}')`);
  return new Map(rows.map(r => [String(r['column_name']), String(r['column_type'])]));
}

const DIMENSIONS: DimensionsConfig = {
  builtIn: [
    { name: asDimensionId('service'), label: 'Service', field: 'service' },
    { name: asDimensionId('account'), label: 'Account', field: 'account_id', displayField: 'account_name' },
  ],
  tags: [{ tagName: 'Team', label: 'Team' }],
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'cg-focus-folder-'));
  instance = await DuckDBInstance.create();
  conn = await instance.connect();
  // East of UTC on purpose: a billing period cut in the session's zone would
  // file the last evening of a month under the next one.
  await conn.run(`SET TimeZone = 'Asia/Tokyo'`);
  azureParquet = (await writeSampleParquet(conn, 'azure', join(root, 'samples'), 'native')).parquetPath;
}, 60_000);

afterAll(async () => {
  conn.disconnectSync();
  instance.closeSync();
  await rm(root, { recursive: true, force: true });
});

describe('canonicalizeFocusFiles on any vendor\'s FOCUS files', () => {
  it('rewrites the Azure export into the query contract, whatever it is delivered as', async () => {
    const fromParquet = await canonicalize([azureParquet], 'parquet');
    const fromCsv = await canonicalize([AZURE_CSV], 'csv');

    for (const { output, result } of [fromParquet, fromCsv]) {
      expect(result.rows).toBe(SAMPLE_ROW_COUNT);
      expect(result.currencies).toEqual(['EUR']);
      // The two AWS columns are the only ones Azure has no source for.
      expect(result.synthesizedColumns).toEqual(['x_ServiceCode', 'x_Operation']);
      const schema = await schemaOf(output);
      for (const column of REQUIRED_FOCUS_COLUMNS) expect(schema.has(column), column).toBe(true);
      expect(schema.get('Tags')).toBe('MAP(VARCHAR, VARCHAR)');
      expect(schema.get('BilledCost')).toBe('DOUBLE');
      expect(schema.get('ChargePeriodStart')).toBe('TIMESTAMP');
      // FOCUS columns outside the contract get their specification type from
      // both formats, so a Parquet month and a CSV month read together.
      expect(schema.get('BillingPeriodStart')).toBe('TIMESTAMP');
      expect(schema.get('ListUnitPrice')).toBe('DOUBLE');
      expect(schema.get('BillingCurrency')).toBe('VARCHAR');
      expect(schema.get('SkuPriceDetails')).toBe('VARCHAR');
      const [total] = await rowsOf(`SELECT ROUND(SUM(BilledCost), 2) AS billed, COUNT(*) FILTER (WHERE x_ServiceCode = ServiceName) AS coded FROM read_parquet('${output}')`);
      expect(total?.['billed']).toBeCloseTo(SAMPLE_BILLED_TOTAL, 2);
      expect(Number(total?.['coded'])).toBe(SAMPLE_ROW_COUNT);
    }

    // A vendor's own `x_` columns pass through: typed from Parquet, text from CSV.
    expect((await schemaOf(fromParquet.output)).get('x_BilledCostInUsd')).toBe('DECIMAL(29,10)');
    expect((await schemaOf(fromCsv.output)).get('x_BilledCostInUsd')).toBe('VARCHAR');
  });

  it('reads tags from a MAP, a JSON object, a braceless object and repeated records alike', async () => {
    const dir = await freshDir('tags');
    const file = await writeParquet(join(dir, 'tags.parquet'), [
      `${chargeRow({ charge: '2026-05-01', cost: 1 })}, 'a' AS id, '{"Team":"core","cost-centre":42,"empty":null}' AS Tags`,
      `${chargeRow({ charge: '2026-05-01', cost: 1 })}, 'b', '"Team": "edge","env": "prod"'`,
      `${chargeRow({ charge: '2026-05-01', cost: 1 })}, 'c', 'not json at all'`,
      `${chargeRow({ charge: '2026-05-01', cost: 1 })}, 'd', NULL`,
      `${chargeRow({ charge: '2026-05-01', cost: 1 })}, 'e', '["a","list"]'`,
    ].join(' UNION ALL '));
    const { output } = await canonicalize([file], 'parquet');
    const rows = await rowsOf(`SELECT id, Tags['Team'] AS team, Tags['cost-centre'] AS centre, cardinality(Tags) AS n FROM read_parquet('${output}') ORDER BY id`);
    expect(rows.map(r => [r['id'], r['team'], r['centre'], Number(r['n'])])).toEqual([
      ['a', 'core', '42', 3],
      ['b', 'edge', null, 2],
      // Tags that can't be read as an object leave the row untagged; they
      // never fail the period.
      ['c', null, null, 0],
      ['d', null, null, 0],
      ['e', null, null, 0],
    ]);

    const mapFile = await writeParquet(join(dir, 'map.parquet'), `${chargeRow({ charge: '2026-05-01', cost: 1 })}, MAP {'Team': 'core'} AS Tags`);
    const recordsFile = await writeParquet(join(dir, 'records.parquet'), `${chargeRow({ charge: '2026-05-01', cost: 1 })}, [{'Key': 'Team', 'Value': 'core'}, {'Key': 'Team', 'Value': 'later'}] AS Tags`);
    for (const source of [mapFile, recordsFile]) {
      const [row] = await rowsOf(`SELECT Tags['Team'] AS team FROM read_parquet('${(await canonicalize([source], 'parquet')).output}')`);
      expect(row?.['team']).toBe('core');
    }
  });

  it('bills a vendor with no sub-accounts to its billing account', async () => {
    const dir = await freshDir('accounts');
    const none = await writeParquet(join(dir, 'none.parquet'), `${chargeRow({ charge: '2026-05-01', cost: 1 })}, 'ba-1' AS BillingAccountId, 'Acme' AS BillingAccountName`);
    const some = await writeParquet(join(dir, 'some.parquet'), [
      `${chargeRow({ charge: '2026-05-01', cost: 1 })}, 'ba-1' AS BillingAccountId, 'Acme' AS BillingAccountName, 'sub-1' AS SubAccountId, 'Web' AS SubAccountName`,
      `${chargeRow({ charge: '2026-05-01', cost: 1 })}, 'ba-1', 'Acme', '', NULL`,
    ].join(' UNION ALL '));

    const lone = await canonicalize([none], 'parquet');
    expect(lone.result.synthesizedColumns).toEqual(expect.arrayContaining(['SubAccountId', 'SubAccountName']));
    expect(await rowsOf(`SELECT SubAccountId, SubAccountName FROM read_parquet('${lone.output}')`)).toEqual([{ SubAccountId: 'ba-1', SubAccountName: 'Acme' }]);

    const both = await canonicalize([some], 'parquet');
    const mixed = await rowsOf(`SELECT SubAccountId, SubAccountName FROM read_parquet('${both.output}') ORDER BY 1`);
    expect(mixed).toEqual([{ SubAccountId: 'ba-1', SubAccountName: 'Acme' }, { SubAccountId: 'sub-1', SubAccountName: 'Web' }]);
    // The names the app will show the accounts under.
    expect(both.result.accountNames).toEqual([['ba-1', 'Acme'], ['sub-1', 'Web']]);
  });

  it('keeps only the asked billing period, cut in UTC and by BillingPeriodStart where there is one', async () => {
    const dir = await freshDir('periods');
    const file = await writeParquet(join(dir, 'two-months.parquet'), [
      // The last evening of May, UTC: June in the session's zone (Tokyo).
      chargeRow({ billing: '2026-05-01', charge: '2026-05-31 23:30:00', cost: 5, extra: `'may' AS label` }),
      // A June charge billed to May (a late-arriving correction).
      chargeRow({ billing: '2026-05-01', charge: '2026-06-02', cost: 7, extra: `'late'` }),
      chargeRow({ billing: '2026-06-01', charge: '2026-06-03', cost: 11, extra: `'june'` }),
    ].join(' UNION ALL '));

    const may = await canonicalize([file], 'parquet', '2026-05');
    const june = await canonicalize([file], 'parquet', '2026-06');
    const labels = async (path: string): Promise<unknown[]> => (await rowsOf(`SELECT label FROM read_parquet('${path}') ORDER BY 1`)).map(r => r['label']);
    expect(await labels(may.output)).toEqual(['late', 'may']);
    expect(await labels(june.output)).toEqual(['june']);
  });

  it('names the FOCUS columns a file lacks instead of writing one that queries as zero', async () => {
    const dir = await freshDir('not-focus');
    const file = await writeParquet(join(dir, 'usage.parquet'), `SELECT TIMESTAMP '2026-05-01' AS ChargePeriodStart, 1.5 AS Cost, 'x' AS ServiceName`);
    const failure = await canonicalize([file], 'parquet').then(() => null, (err: unknown) => err);
    expect(failure).toBeInstanceOf(FocusCanonicalizeError);
    expect(failure).toMatchObject({
      message: 'These files are missing FOCUS column(s) BilledCost, EffectiveCost, ChargeCategory — check that the folder holds FOCUS 1.2 cost and usage files and not another report',
      missingColumns: ['BilledCost', 'EffectiveCost', 'ChargeCategory'],
    });
  });

  it('reads the file it is given, not the ones its name matches as a glob', async () => {
    const dir = await freshDir('glob');
    // Read as glob syntax, `run[12]` is `run1` or `run2`.
    const asked = await writeParquet(join(dir, 'run[12]', 'part.parquet'), chargeRow({ charge: '2026-05-01', cost: 1 }));
    await writeParquet(join(dir, 'run1', 'part.parquet'), [
      chargeRow({ charge: '2026-05-01', cost: 100 }),
      chargeRow({ charge: '2026-05-02', cost: 100 }),
      chargeRow({ charge: '2026-05-03', cost: 100 }),
    ].join(' UNION ALL '));

    const { output, result } = await canonicalize([asked], 'parquet');
    expect(result.rows).toBe(1);
    const [row] = await rowsOf(`SELECT SUM(BilledCost) AS billed FROM read_parquet('${output}')`);
    expect(Number(row?.['billed'])).toBe(1);

    // The folder listing asks each file the same way: 1 row and 3, not 3 twice.
    const listing = await listFocusFolder({ folder: dir, readRows: reader });
    expect(listing.periods.map(p => [p.period, p.rows, p.files.length])).toEqual([['2026-05', 4, 2]]);
  });

  it('reads a text timestamp at the instant its offset gives', async () => {
    const dir = await freshDir('offsets');
    const file = join(dir, 'charges.csv');
    await writeFile(file, [
      'ChargePeriodStart,BilledCost,EffectiveCost,ServiceName,ChargeCategory,label',
      // 04:30 on June 1st, UTC.
      '2026-05-31T23:30:00-05:00,1,1,Widgets,Usage,west',
      // 23:30 on May 31st, UTC.
      '2026-06-01T01:30:00+02:00,1,1,Widgets,Usage,east',
      '2026-05-31T23:30:00Z,1,1,Widgets,Usage,utc',
      '2026-05-31 23:30:00,1,1,Widgets,Usage,bare',
    ].join('\n'));

    const may = await canonicalize([file], 'csv', '2026-05');
    expect(await rowsOf(`SELECT label, strftime(ChargePeriodStart, '%Y-%m-%d %H:%M') AS at FROM read_parquet('${may.output}') ORDER BY 1`)).toEqual([
      { label: 'bare', at: '2026-05-31 23:30' },
      { label: 'east', at: '2026-05-31 23:30' },
      { label: 'utc', at: '2026-05-31 23:30' },
    ]);
    // The listing files each row under the same period the rewrite does.
    const listing = await listFocusFolder({ folder: dir, readRows: reader });
    expect(listing.periods.map(p => [p.period, p.rows])).toEqual([['2026-06', 1], ['2026-05', 3]]);
  });

  it('reads files whose timestamps differ in type together, on a connection of its own', async () => {
    const dir = await freshDir('mixed-zones');
    // One vendor writes the column with a zone, another without. Read
    // together, the second is cast to the first's type in the session's zone:
    // the sync's own connection is in UTC, where that changes nothing.
    const zoned = await writeParquet(join(dir, 'zoned.parquet'),
      `SELECT TIMESTAMPTZ '2026-05-01 00:00:00+00' AS BillingPeriodStart, TIMESTAMPTZ '2026-05-31 23:30:00+00' AS ChargePeriodStart, `
      + `1::DOUBLE AS BilledCost, 1::DOUBLE AS EffectiveCost, 'Widgets' AS ServiceName, 'Usage' AS ChargeCategory`);
    const naive = await writeParquet(join(dir, 'naive.parquet'), chargeRow({ billing: '2026-05-01', charge: '2026-05-31 23:30:00', cost: 2 }));

    const owned = await createOwnedConnection();
    try {
      expect((await readRows(owned.connection, `SELECT current_setting('TimeZone')`, 1))[0]?.[0]).toBe('UTC');
      const output = join(await freshDir('out'), 'part-0.parquet');
      const result = await canonicalizeFocusFiles({
        files: [zoned, naive], format: 'parquet', outputPath: output, dialect: GENERIC_FOCUS_DIALECT, period: '2026-05', connection: owned.connection,
      });
      expect(result.rows).toBe(2);
      expect(await rowsOf(`SELECT DISTINCT strftime(ChargePeriodStart, '%Y-%m-%d %H:%M') AS at FROM read_parquet('${output}')`)).toEqual([{ at: '2026-05-31 23:30' }]);
    } finally {
      owned.close();
    }
  });
});

describe('listFocusFolder', () => {
  it('reads only the latest run of an Azure date range', async () => {
    const folder = await freshDir('azure-runs');
    const range = join(folder, 'costs', 'focus-export', '20260501-20260531');
    const early = await place(azureParquet, range, 'run-early', 'part_0_0001.parquet');
    await place(azureParquet, range, 'run-late', 'part_0_0001.parquet');
    await writeFile(join(range, 'run-early', 'manifest.json'), JSON.stringify({ runInfo: { submittedTime: '2026-05-10T04:00:00.000Z' } }));
    // Either name the manifest goes by.
    await writeFile(join(range, 'run-late', '_manifest.json'), JSON.stringify({ runInfo: { submittedTime: '2026-05-31T04:00:00.000Z' } }));
    // The earlier run's files are the newer ones on disk (a re-download):
    // the manifests decide, not the modification times.
    const future = new Date(Date.now() + 60_000);
    await utimes(early, future, future);

    const listing = await listFocusFolder({ folder, readRows: reader });

    expect(listing.periods.map(p => [p.period, p.rows, p.currencies])).toEqual([[SAMPLE_MONTH, SAMPLE_ROW_COUNT, ['EUR']]]);
    expect(listing.periods[0]?.files.map(f => f.relPath)).toEqual(['costs/focus-export/20260501-20260531/run-late/part_0_0001.parquet']);
    expect(listing.issues).toEqual(['1 earlier export run left out: only the latest run of each date range is read.']);

    // Without manifests, the newest files win.
    await rm(join(range, 'run-early', 'manifest.json'));
    expect((await scanFocusFolder(folder)).supersededRuns).toEqual(['costs/focus-export/20260501-20260531/run-late']);
  });

  it('lists a file under every period it holds rows of, and leaves out what is not FOCUS', async () => {
    const folder = await freshDir('mixed');
    await writeParquet(join(folder, 'exports', 'two-months.parquet'), [
      chargeRow({ billing: '2026-05-01', charge: '2026-05-31 23:30:00', cost: 5 }),
      chargeRow({ billing: '2026-06-01', charge: '2026-06-03', cost: 11 }),
      chargeRow({ billing: '2026-06-01', charge: '2026-06-04', cost: 11 }),
    ].join(' UNION ALL '));
    await place(AZURE_CSV, folder, 'may.csv');
    await writeFile(join(folder, 'notes.csv'), 'date,what\n2026-05-01,hello\n');
    await writeFile(join(folder, 'broken.parquet'), 'this is not parquet');
    await writeFile(join(folder, 'readme.txt'), 'ignored');
    await mkdir(join(folder, '.hidden'));
    await place(AZURE_CSV, folder, '.hidden', 'copy.csv');

    const listing = await listFocusFolder({ folder, readRows: reader });

    expect(listing.fileCount).toBe(4);
    expect(listing.periods.map(p => [p.period, p.rows, p.files.map(f => f.relPath)])).toEqual([
      ['2026-06', 2, ['exports/two-months.parquet']],
      [SAMPLE_MONTH, SAMPLE_ROW_COUNT + 1, ['exports/two-months.parquet', 'may.csv']],
    ]);
    expect(listing.entries.map(e => e.key)).toEqual([
      focusFolderKey('2026-06', 'exports/two-months.parquet'),
      focusFolderKey('2026-05', 'exports/two-months.parquet'),
      focusFolderKey('2026-05', 'may.csv'),
    ]);
    expect(listing.entries[0]?.key).toBe('billing_period=2026-06/exports%2Ftwo-months.parquet');
    expect(listing.issues).toHaveLength(2);
    expect(listing.issues[0]).toMatch(/^broken\.parquet is left out: it could not be read \(/);
    expect(listing.issues[1]).toBe('notes.csv is left out: it has no ChargePeriodStart column, so it is not a FOCUS cost and usage file.');
  });

  it('asks a file once, and again only after it changes', async () => {
    const folder = await freshDir('index');
    const dataDir = await freshDir('index-data');
    const indexPath = focusIndexPath(dataDir, asProviderName('azure-main'));
    const file = await place(azureParquet, folder, 'may.parquet');
    await writeFile(join(folder, 'notes.csv'), 'date,what\n2026-05-01,hello\n');

    const first = countingReader();
    const before = await listFocusFolder({ folder, readRows: first.read, indexPath });
    expect(first.statements.length).toBeGreaterThan(0);

    const second = countingReader();
    const again = await listFocusFolder({ folder, readRows: second.read, indexPath });
    expect(second.statements).toEqual([]);
    expect(again).toEqual(before);

    const later = new Date(Date.now() + 60_000);
    await utimes(file, later, later);
    const third = countingReader();
    const changed = await listFocusFolder({ folder, readRows: third.read, indexPath });
    expect(third.statements.every(sql => sql.includes('may.parquet'))).toBe(true);
    expect(third.statements.length).toBeGreaterThan(0);
    expect(changed.entries[0]?.contentHash).not.toBe(before.entries[0]?.contentHash);

    // An index written for another folder is not this folder's.
    const elsewhere = await freshDir('index-elsewhere');
    await place(azureParquet, elsewhere, 'may.parquet');
    const fourth = countingReader();
    await listFocusFolder({ folder: elsewhere, readRows: fourth.read, indexPath });
    expect(fourth.statements.length).toBeGreaterThan(0);
  });

  it('asks no more files at once than its caller allows', async () => {
    const folder = await freshDir('probe-limit');
    for (const name of ['a', 'b', 'c']) await place(azureParquet, folder, `${name}.parquet`);
    let inFlight = 0;
    let most = 0;
    const counting: FocusRowReader = async (sql, columns) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      try {
        return await readRows(conn, sql, columns.length);
      } finally {
        inFlight -= 1;
      }
    };

    // A sync's one connection runs one statement at a time.
    await listFocusFolder({ folder, readRows: counting, probeConcurrency: 1 });
    expect(most).toBe(1);

    most = 0;
    await listFocusFolder({ folder, readRows: counting });
    expect(most).toBe(3);
  });

  it('marks a period stale when one of its files is removed', async () => {
    const folder = await freshDir('removal');
    await place(azureParquet, folder, 'a.parquet');
    const second = await place(azureParquet, folder, 'b.parquet');
    const before = await listFocusFolder({ folder, readRows: reader });
    await rm(second);
    const after = await listFocusFolder({ folder, readRows: reader });

    const hashOf = (listing: typeof before, relPath: string): string | undefined =>
      listing.entries.find(e => e.key === focusFolderKey(SAMPLE_MONTH, relPath))?.contentHash;
    expect(hashOf(after, 'a.parquet')).toBeDefined();
    expect(hashOf(after, 'a.parquet')).not.toBe(hashOf(before, 'a.parquet'));
  });

  it('keeps a run whole when it holds folders of its own, and counts the files after the runs are set aside', async () => {
    const folder = await freshDir('azure-nested');
    const range = join(folder, 'export', '20260501-20260531');
    await place(azureParquet, range, 'run-early', 'part_0_0001.parquet');
    // The later run, split over two folders of its own: one run, not two.
    const first = await place(azureParquet, range, 'run-late', 'chunk-a', 'part_0_0001.parquet');
    const second = await place(azureParquet, range, 'run-late', 'chunk-b', 'part_1_0001.parquet');
    const future = new Date(Date.now() + 60_000);
    await utimes(first, future, future);
    await utimes(second, future, future);

    const scan = await scanFocusFolder(folder);
    expect(scan.files.map(f => f.relPath)).toEqual([
      'export/20260501-20260531/run-late/chunk-a/part_0_0001.parquet',
      'export/20260501-20260531/run-late/chunk-b/part_1_0001.parquet',
    ]);
    expect(scan.supersededRuns).toEqual(['export/20260501-20260531/run-early']);
  });

  it('fails the listing, not the file, when the engine itself fails', async () => {
    const folder = await freshDir('engine');
    await place(azureParquet, folder, 'may.parquet');
    const stopped = new Error('The query engine stopped unexpectedly');
    await expect(listFocusFolder({
      folder,
      readRows: () => Promise.reject(stopped),
      isEngineFailure: err => err === stopped,
    })).rejects.toBe(stopped);
  });

  // Permission bits stop neither Windows nor root.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('names the entry it may not read, not the folder that holds it', async () => {
    const folder = await freshDir('locked');
    await place(azureParquet, folder, 'may.parquet');
    const locked = join(folder, 'private');
    await mkdir(locked);
    await chmod(locked, 0o000);
    try {
      await expect(scanFocusFolder(folder)).rejects.toThrow(`CostGoblin is not allowed to read ${locked}.`);
    } finally {
      await chmod(locked, 0o755);
    }
  });

  it('says so when the folder is not there', async () => {
    const missing = join(root, 'never-created');
    await expect(scanFocusFolder(missing)).rejects.toThrow(FocusFolderError);
    await expect(scanFocusFolder(missing)).rejects.toThrow(`The folder ${missing} does not exist. If it is on an external or network drive, connect it and try again.`);
  });
});

describe('syncFocusFolderPeriods', () => {
  const provider = asProviderName('azure-main');
  const auth = { kind: 'focus-folder' } as const;

  async function inventory(folder: string, dataDir: string): Promise<Awaited<ReturnType<typeof getDataInventory>>> {
    return getDataInventory(folder, auth, dataDir, provider, 'daily', createFocusFolderStore({ dataDir, providerName: provider, readRows: reader }));
  }

  it('installs each period where the query layer reads it, and the inventory then calls it up to date', async () => {
    const folder = await freshDir('sync');
    const dataDir = await freshDir('sync-data');
    const parquet = await place(azureParquet, folder, 'export', '20260501-20260531', 'run', 'part_0_0001.parquet');
    // The same month again as CSV: one period, two formats.
    await place(AZURE_CSV, folder, 'export', 'corrections.csv');

    const before = await inventory(folder, dataDir);
    expect(before.periods.map(p => [p.period, p.localStatus, p.files.length])).toEqual([[SAMPLE_MONTH, 'missing', 2]]);

    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const progress: string[] = [];
    const result = await syncFocusFolderPeriods({
      folder,
      providerName: provider,
      dataDir,
      files: before.periods.flatMap(p => p.files),
      connection: conn,
      onProgress: p => { progress.push(`${p.phase} ${String(p.filesDone)}/${String(p.filesTotal)}`); },
    });
    const warnings = warn.mock.calls.map(([message]) => message);
    const notes = info.mock.calls.map(([message]) => message);
    warn.mockRestore();
    info.mockRestore();

    expect(result).toEqual({ filesDownloaded: 2, rowsProcessed: SAMPLE_ROW_COUNT * 2 });
    expect(progress).toEqual(['repartitioning 0/1', 'done 1/1']);
    // One currency is the folder's own, shown as billed: a line, no warning.
    expect(warnings).toEqual([]);
    expect(notes).toContain('azure-main is billed in EUR. Its amounts are kept as billed.');
    const periodDir = join(dataDir, 'azure-main', 'raw', `daily-${SAMPLE_MONTH}`);
    expect((await readdir(periodDir)).sort()).toEqual(['part-0.parquet', 'part-1.parquet']);
    expect((await readdir(join(dataDir, 'azure-main', 'raw'))).filter(name => name.startsWith('.'))).toEqual([]);

    // The query layer reads the Parquet-born and the CSV-born file together.
    const source = buildSource({
      dataDir, tier: 'daily', dimensions: DIMENSIONS, costMetric: 'billed',
      providers: [{ name: provider, type: 'focus', periods: [SAMPLE_MONTH] }],
    });
    const [row] = await rowsOf(`SELECT COUNT(*) AS n, ROUND(SUM(cost), 2) AS total, COUNT(${tagSqlColumn({ tagName: 'Team' })}) AS tagged FROM ${source}`);
    expect(Number(row?.['n'])).toBe(SAMPLE_ROW_COUNT * 2);
    expect(row?.['total']).toBeCloseTo(SAMPLE_BILLED_TOTAL * 2, 2);
    expect(Number(row?.['tagged'])).toBeGreaterThan(0);

    const synced = await inventory(folder, dataDir);
    expect(synced.periods.map(p => [p.period, p.localStatus])).toEqual([[SAMPLE_MONTH, 'repartitioned']]);
    expect(Object.keys((await readEtags(dataDir, provider, 'daily'))[SAMPLE_MONTH] ?? {})).toHaveLength(2);

    // A subscription's id is a GUID: the name its rows give it is kept for display.
    const names = await readFocusAccountNames(dataDir, provider);
    expect(names.get('3f1e7c20-0001-4a5b-9c3d-8e2f10a4b6c1')).toBe('Platform Production');
    expect(names.size).toBe(4);

    // A newer copy of a file makes the period stale again.
    const later = new Date(Date.now() + 60_000);
    await utimes(parquet, later, later);
    expect((await inventory(folder, dataDir)).periods.map(p => p.localStatus)).toEqual(['stale']);
  });

  it('reads the period off each requested key and the files off the folder as it is now', async () => {
    const folder = await freshDir('sync-keys');
    const dataDir = await freshDir('sync-keys-data');
    await place(azureParquet, folder, 'may.parquet');

    // A key naming a file that is not in the folder still only asks for its period.
    const result = await syncFocusFolderPeriods({
      folder, providerName: provider, dataDir, connection: conn,
      files: [{ key: focusFolderKey(SAMPLE_MONTH, '../../etc/passwd'), contentHash: 'x', size: 1 }],
    });
    expect(result).toEqual({ filesDownloaded: 1, rowsProcessed: SAMPLE_ROW_COUNT });
    const saved = (await readEtags(dataDir, provider, 'daily'))[SAMPLE_MONTH] ?? {};
    expect(Object.keys(saved)).toEqual([focusFolderKey(SAMPLE_MONTH, 'may.parquet')]);
  });

  it('warns when one folder holds amounts in more than one currency', async () => {
    const folder = await freshDir('sync-currencies');
    const dataDir = await freshDir('sync-currencies-data');
    await writeParquet(join(folder, 'eur.parquet'), `${chargeRow({ charge: '2026-05-01', cost: 1 })}, 'EUR' AS BillingCurrency`);
    await writeParquet(join(folder, 'usd.parquet'), `${chargeRow({ charge: '2026-05-02', cost: 1 })}, 'USD' AS BillingCurrency`);

    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      await syncFocusFolderPeriods({
        folder, providerName: provider, dataDir, connection: conn,
        files: [{ key: focusFolderKey('2026-05', 'eur.parquet'), contentHash: 'x', size: 1 }],
      });
      expect(warn.mock.calls.map(([message]) => message)).toEqual([
        'azure-main holds amounts in EUR, USD. They are kept as billed and cannot be converted: a total adds them as they are.',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the account names of earlier syncs, and the newest name of each', async () => {
    const dataDir = await freshDir('names-data');
    expect((await readFocusAccountNames(dataDir, provider)).size).toBe(0);
    await mergeFocusAccountNames(dataDir, provider, new Map([['sub-1', 'Web'], ['sub-2', 'Data']]));
    await mergeFocusAccountNames(dataDir, provider, new Map([['sub-2', 'Data Platform'], ['sub-3', 'Ops']]));
    expect([...await readFocusAccountNames(dataDir, provider)]).toEqual([['sub-1', 'Web'], ['sub-2', 'Data Platform'], ['sub-3', 'Ops']]);

    // A file that doesn't parse reads as no names: the next sync writes it again.
    await writeFile(focusAccountNamesPath(dataDir, provider), '{"version":1,"names":', 'utf-8');
    expect((await readFocusAccountNames(dataDir, provider)).size).toBe(0);
  });

  it('fails the sync when the engine fails on a file, rather than install the period without it', async () => {
    const folder = await freshDir('sync-oom');
    const dataDir = await freshDir('sync-oom-data');
    await place(azureParquet, folder, 'may.parquet');
    // The engine gives out on the second file asked: what it says is about
    // itself, not about the file.
    const csv = await place(AZURE_CSV, folder, 'more.csv');
    const failing = {
      run: (sql: string) => sql.includes('more.csv')
        ? Promise.reject(new Error('Out of Memory Error: failed to allocate data of size 2.0 GiB (1.9 GiB/2.0 GiB used)'))
        : conn.run(sql),
    };

    await expect(syncFocusFolderPeriods({
      folder, providerName: provider, dataDir, connection: failing,
      files: [{ key: focusFolderKey(SAMPLE_MONTH, 'may.parquet'), contentHash: 'x', size: 1 }],
    })).rejects.toThrow('Out of Memory Error');
    await expect(readdir(join(dataDir, 'azure-main', 'raw'))).rejects.toThrow(/ENOENT/);
    expect(await readEtags(dataDir, provider, 'daily')).toEqual({});

    // A file that is itself unreadable is left out, and the rest syncs.
    await writeFile(csv, 'not,a,focus\n1,2,3\n', 'utf-8');
    const result = await syncFocusFolderPeriods({
      folder, providerName: provider, dataDir, connection: conn,
      files: [{ key: focusFolderKey(SAMPLE_MONTH, 'may.parquet'), contentHash: 'x', size: 1 }],
    });
    expect(result).toEqual({ filesDownloaded: 1, rowsProcessed: SAMPLE_ROW_COUNT });
  });

  it('fails rather than report a sync of nothing', async () => {
    const folder = await freshDir('sync-gone');
    const dataDir = await freshDir('sync-gone-data');
    await place(azureParquet, folder, 'may.parquet');

    await expect(syncFocusFolderPeriods({
      folder, providerName: provider, dataDir, connection: conn,
      files: [{ key: focusFolderKey('2024-01', 'old.parquet'), contentHash: 'x', size: 1 }],
    })).rejects.toThrow(`None of the requested billing periods (2024-01) is in ${folder} any more; nothing was read.`);
    await expect(syncFocusFolderPeriods({
      folder, providerName: provider, dataDir, connection: conn,
      files: [{ key: 'part-0.parquet', contentHash: 'x', size: 1 }],
    })).rejects.toThrow('None of the 1 requested file(s) names a billing period; nothing was read.');
    await expect(readdir(join(dataDir, 'azure-main', 'raw'))).rejects.toThrow(/ENOENT/);
  });

  it('lists an empty folder as an error that says what it looked for', async () => {
    const folder = await freshDir('empty');
    const dataDir = await freshDir('empty-data');
    await expect(inventory(folder, dataDir)).rejects.toThrow(`No FOCUS data found in ${folder}. It holds no .parquet, .csv or .csv.gz file.`);
    await writeFile(join(folder, 'notes.csv'), 'date,what\n2026-05-01,hello\n');
    await expect(inventory(folder, dataDir)).rejects.toThrow(
      `No FOCUS data found in ${folder}. notes.csv is left out: it has no ChargePeriodStart column, so it is not a FOCUS cost and usage file.`,
    );
    // The verdict is kept, so the file is not read again while it stays the same.
    const index: unknown = JSON.parse(await readFile(focusIndexPath(dataDir, provider), 'utf-8'));
    expect(index).toMatchObject({ version: 1, folder, files: { 'notes.csv': { periods: {} } } });

    // The reason given is the latest run's file, not the note that an earlier
    // run was set aside: that one explains no empty listing.
    const runs = await freshDir('empty-runs');
    const range = join(runs, 'export', '20260501-20260531');
    await place(azureParquet, range, 'run-early', 'part.parquet');
    await mkdir(join(range, 'run-late'), { recursive: true });
    const late = join(range, 'run-late', 'notes.csv');
    await writeFile(late, 'date,what\n2026-05-01,hello\n');
    const later = new Date(Date.now() + 60_000);
    await utimes(late, later, later);
    await expect(inventory(runs, await freshDir('empty-runs-data'))).rejects.toThrow(
      `No FOCUS data found in ${runs}. export/20260501-20260531/run-late/notes.csv is left out: it has no ChargePeriodStart column, so it is not a FOCUS cost and usage file.`,
    );
  });
});
