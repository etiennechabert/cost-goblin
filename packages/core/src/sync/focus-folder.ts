import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { logger } from '../logger/logger.js';
import type { ProviderName } from '../types/branded.js';
import { isStringRecord } from '../utils/json.js';
import { billingPeriodSql, focusReadExpr } from './focus-canonicalize.js';
import type { FocusFileFormat } from './focus-canonicalize.js';
import type { ManifestFileEntry } from './manifest.js';
import type { ObjectStoreHandle } from './object-store.js';
import { providerMetaDir } from './provider-paths.js';

/** A generic FOCUS source is a folder on this computer, in whatever layout
 *  its vendor (or the user) left it: Azure's
 *  `<export>/<YYYYMMDD-YYYYMMDD>/<run>/part_*.parquet`, Oracle's
 *  `FOCUS Reports/<yyyy>/<mm>/<dd>/*.csv.gz`, or three files side by side. So
 *  nothing here reads a billing period off a path. Each file is asked, once,
 *  which billing periods its rows belong to (`billingPeriodSql`), and the
 *  answer is kept beside the provider's other sync state for as long as the
 *  file's size and modification time stay the same.
 *
 *  That answer is then presented to the rest of the sync stack as what it
 *  already understands: a listing of `billing_period=YYYY-MM/<file>` keys with
 *  a content hash each, one per (period, file) pair. The inventory, retention,
 *  auto-sync and the Data & Sync view work on it unchanged. */

/** Bump when the rewrite changes what a period's files hold: it is part of
 *  every content hash, so every period reads as stale and is rewritten. */
const FOCUS_REWRITE_REVISION = 1;

const INDEX_VERSION = 1;
const INDEX_FILE = 'focus-index.json';

/** A folder is somebody's own directory, not an export bucket: bound the walk
 *  so pointing the source at `/` or a home directory fails with a message
 *  instead of walking the disk. */
const MAX_FILES = 5000;
const MAX_DEPTH = 12;
/** The walk's own bound, above `MAX_FILES`: an Azure export that keeps every
 *  run holds many times the files that are read, and the runs can only be
 *  told apart once they are all listed. */
const MAX_WALKED_FILES = 50_000;

/** Azure Cost Management files a month's export under a folder named for its
 *  date range. */
const DATE_RANGE_FOLDER = /^\d{8}-\d{8}$/;

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

export interface FocusFolderFile {
  /** Path below the folder, `/`-separated on every platform. */
  readonly relPath: string;
  readonly absPath: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly format: FocusFileFormat;
}

/** The format of a file by its name, or null for a file that is not read. */
export function focusFileFormat(name: string): FocusFileFormat | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.parquet')) return 'parquet';
  if (lower.endsWith('.csv') || lower.endsWith('.csv.gz')) return 'csv';
  return null;
}

export interface FocusFolderScan {
  readonly files: readonly FocusFolderFile[];
  /** Export-run folders left out because a later run of the same date range
   *  is there too (see `dropSupersededRuns`), `/`-separated. */
  readonly supersededRuns: readonly string[];
}

/** A scan that found the folder itself unusable. Its message is written for
 *  the user. */
export class FocusFolderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FocusFolderError';
  }
}

function tooManyFiles(limit: number): FocusFolderError {
  return new FocusFolderError(`The folder holds more than ${String(limit)} Parquet and CSV files. Point the source at the folder that holds the FOCUS files.`);
}

async function walk(dir: string, rel: string, depth: number, out: FocusFolderFile[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  // Sorted, so the same folder always lists in the same order.
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    // Hidden entries are never an export's: `.DS_Store`, `.Trash`, a `.git`.
    if (entry.name.startsWith('.')) continue;
    const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
    const absPath = join(dir, entry.name);
    // `isDirectory` / `isFile` are false for a symlink: links are not
    // followed, so a folder can't pull in files from outside itself.
    if (entry.isDirectory()) {
      if (depth >= MAX_DEPTH) {
        throw new FocusFolderError(`The folder is nested more than ${String(MAX_DEPTH)} levels deep at ${relPath}. Point the source at the folder that holds the FOCUS files.`);
      }
      await walk(absPath, relPath, depth + 1, out);
      continue;
    }
    if (!entry.isFile()) continue;
    const format = focusFileFormat(entry.name);
    if (format === null) continue;
    const info = await stat(absPath);
    out.push({ relPath, absPath, size: info.size, mtimeMs: Math.round(info.mtimeMs), format });
    if (out.length > MAX_WALKED_FILES) throw tooManyFiles(MAX_WALKED_FILES);
  }
}

/** The export run `relPath` belongs to, when it sits under a folder named for
 *  a date range: that folder, and the run's own directory, which is the
 *  range's child on the way to the file (the range itself for a file directly
 *  in it). Null outside any date-range folder. */
function exportRunOf(relPath: string): { readonly range: string; readonly runDir: string } | null {
  const segments = relPath.split('/').slice(0, -1);
  for (let i = segments.length - 1; i >= 0; i--) {
    if (!DATE_RANGE_FOLDER.test(segments[i] ?? '')) continue;
    // One level below the range, however deep the file is: a run that keeps
    // its files in folders of its own is still one run.
    return { range: segments.slice(0, i + 1).join('/'), runDir: segments.slice(0, Math.min(i + 2, segments.length)).join('/') };
  }
  return null;
}

/** Azure's own docs name the run's manifest `manifest.json`; exports in the
 *  wild are also described with `_manifest.json`. */
const MANIFEST_NAMES = ['manifest.json', '_manifest.json'] as const;

async function manifestSubmittedTime(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) return null;
    const parsed: unknown = JSON.parse(await readFile(path, 'utf-8'));
    if (!isStringRecord(parsed)) return null;
    const runInfo = parsed['runInfo'];
    if (!isStringRecord(runInfo)) return null;
    const submitted = runInfo['submittedTime'];
    const time = typeof submitted === 'string' ? Date.parse(submitted) : Number.NaN;
    return Number.isFinite(time) ? time : null;
  } catch {
    return null;
  }
}

/** When an export run was submitted, from the manifest Azure writes beside
 *  its files (`runInfo.submittedTime`), or null. */
async function manifestRunTime(runDir: string): Promise<number | null> {
  const times = await Promise.all(MANIFEST_NAMES.map(name => manifestSubmittedTime(join(runDir, name))));
  return times.find(time => time !== null) ?? null;
}

interface DatedRun {
  readonly runDir: string;
  readonly manifestTime: number | null;
  readonly newestFile: number;
}

/** The runs of one date range that a later run replaces. */
async function supersededRunsOf(folder: string, runs: ReadonlyMap<string, readonly FocusFolderFile[]>): Promise<readonly string[]> {
  if (runs.size < 2) return [];
  const dated: DatedRun[] = await Promise.all([...runs.entries()].map(async ([runDir, runFiles]) => ({
    runDir,
    manifestTime: await manifestRunTime(join(folder, ...runDir.split('/'))),
    newestFile: Math.max(...runFiles.map(f => f.mtimeMs)),
  })));
  // Manifest times are comparable only when every run has one.
  const byManifest = dated.every(run => run.manifestTime !== null);
  const time = (run: DatedRun): number => byManifest ? (run.manifestTime ?? 0) : run.newestFile;
  let latest: DatedRun | undefined;
  for (const run of dated) {
    const delta = latest === undefined ? 1 : time(run) - time(latest);
    if (delta > 0 || (delta === 0 && latest !== undefined && run.runDir.localeCompare(latest.runDir) > 0)) latest = run;
  }
  return dated.filter(run => run !== latest).map(run => run.runDir);
}

/**
 * Keep one export run per date-range folder.
 *
 * An Azure export with "Overwrite data" off keeps every run: each day adds a
 * folder under `<YYYYMMDD-YYYYMMDD>/` holding the whole month to date. Reading
 * them all would count a month once per run, with no error anywhere. So when
 * a date-range folder has more than one directory of files below it, only the
 * latest is read: by its manifest's submitted time, else by its newest file.
 * A folder with no date-range level is read whole.
 *
 * Directories that are no runs (a month someone split by region under a
 * folder named like Azure's) are set aside the same way. Counting a month
 * twice is silent and that is not: the listing says how many were left out.
 */
async function dropSupersededRuns(folder: string, files: readonly FocusFolderFile[]): Promise<FocusFolderScan> {
  const runsByRange = new Map<string, Map<string, FocusFolderFile[]>>();
  const runOfFile = new Map<string, string>();
  for (const file of files) {
    const run = exportRunOf(file.relPath);
    if (run === null) continue;
    runOfFile.set(file.relPath, run.runDir);
    const runs = runsByRange.get(run.range) ?? new Map<string, FocusFolderFile[]>();
    runsByRange.set(run.range, runs);
    runs.set(run.runDir, [...(runs.get(run.runDir) ?? []), file]);
  }

  const superseded = new Set((await Promise.all([...runsByRange.values()].map(runs => supersededRunsOf(folder, runs)))).flat());

  return {
    files: files.filter(file => !superseded.has(runOfFile.get(file.relPath) ?? '')),
    supersededRuns: [...superseded].sort((a, b) => a.localeCompare(b)),
  };
}

/** Every Parquet and CSV file below `folder` that a sync would read. */
export async function scanFocusFolder(folder: string): Promise<FocusFolderScan> {
  const found: FocusFolderFile[] = [];
  try {
    await walk(folder, '', 0, found);
  } catch (err: unknown) {
    if (err instanceof FocusFolderError) throw err;
    const code = isStringRecord(err) ? err['code'] : undefined;
    // What the failure is about: the folder, or an entry below it (a
    // subfolder the user may not read, a file removed mid-walk). Naming the
    // folder for those would send the user after a folder that is there.
    const failedPath = isStringRecord(err) && typeof err['path'] === 'string' ? err['path'] : folder;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new FocusFolderError(failedPath === folder
        ? `The folder ${folder} does not exist. If it is on an external or network drive, connect it and try again.`
        : `${failedPath} went away while the folder was being read. Try again once nothing is writing to ${folder}.`);
    }
    if (code === 'EACCES' || code === 'EPERM') {
      throw new FocusFolderError(`CostGoblin is not allowed to read ${failedPath}. Check the folder's permissions (on macOS, also System Settings > Privacy & Security > Files and Folders).`);
    }
    throw err;
  }
  const scan = await dropSupersededRuns(folder, found);
  // Counted once the runs a later one replaces are set aside: an export that
  // keeps every run is not too large for what is read of it.
  if (scan.files.length > MAX_FILES) throw tooManyFiles(MAX_FILES);
  return scan;
}

// ---------------------------------------------------------------------------
// Which billing periods a file holds
// ---------------------------------------------------------------------------

/** Runs `sql` and returns each row as the values of `columns`, in that order.
 *  `columns` are the first columns of the result, by name: one caller reads
 *  rows by name (the query engine), the other by position (the sync worker's
 *  own connection). */
export type FocusRowReader = (sql: string, columns: readonly string[]) => Promise<readonly (readonly unknown[])[]>;

export interface FocusFilePeriod {
  readonly rows: number;
  readonly currencies: readonly string[];
}

/** What a file was found to hold. `error` is set, and `periods` empty, for a
 *  file that is not a readable FOCUS file. Only the verdict its columns give
 *  (`notFocus`) is kept between listings: any other failure may be gone by
 *  the next one (a drive that dropped, memory that ran out), so the file is
 *  read again. */
interface IndexedFile {
  readonly size: number;
  readonly mtimeMs: number;
  readonly periods: Readonly<Record<string, FocusFilePeriod>>;
  /** Rows with no billing period and no charge period: never written. */
  readonly unfiledRows: number;
  readonly error?: string | undefined;
  readonly notFocus?: true | undefined;
}

type FocusIndex = Readonly<Record<string, IndexedFile>>;

function asCount(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function firstLine(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.split('\n')[0] ?? message;
}

async function probeFile(file: FocusFolderFile, readRows: FocusRowReader, isEngineFailure: (err: unknown) => boolean): Promise<IndexedFile> {
  const base = { size: file.size, mtimeMs: file.mtimeMs };
  const read = focusReadExpr([file.absPath], file.format);
  try {
    const columns = new Map<string, string>();
    for (const [name, type] of await readRows(`DESCRIBE SELECT * FROM ${read}`, ['column_name', 'column_type'])) {
      if (typeof name === 'string') columns.set(name, typeof type === 'string' ? type : '');
    }
    if (!columns.has('ChargePeriodStart')) {
      return { ...base, periods: {}, unfiledRows: 0, notFocus: true, error: 'it has no ChargePeriodStart column, so it is not a FOCUS cost and usage file' };
    }
    const currencies = columns.has('BillingCurrency')
      ? `COALESCE(string_agg(DISTINCT CAST("BillingCurrency" AS VARCHAR), ','), '')`
      : `''`;
    const rows = await readRows(
      `SELECT ${billingPeriodSql(columns)} AS period, CAST(COUNT(*) AS DOUBLE) AS row_count, ${currencies} AS currencies FROM ${read} GROUP BY 1`,
      ['period', 'row_count', 'currencies'],
    );
    const periods: Record<string, FocusFilePeriod> = {};
    let unfiledRows = 0;
    for (const [period, count, currencyList] of rows) {
      if (typeof period !== 'string' || !/^\d{4}-\d{2}$/.test(period)) {
        unfiledRows += asCount(count);
        continue;
      }
      periods[period] = {
        rows: asCount(count),
        currencies: typeof currencyList === 'string'
          ? currencyList.split(',').filter(c => c.length > 0).sort((a, b) => a.localeCompare(b))
          : [],
      };
    }
    return { ...base, periods, unfiledRows };
  } catch (err: unknown) {
    // A failure that says nothing about the file (the query engine stopped)
    // fails the listing: leaving the file out would list its periods without
    // it, and a sync would then rewrite them without its rows.
    if (isEngineFailure(err)) throw err;
    return { ...base, periods: {}, unfiledRows: 0, error: `it could not be read (${firstLine(err)})` };
  }
}

function parseIndexedFile(value: unknown): IndexedFile | null {
  if (!isStringRecord(value)) return null;
  const { size, mtimeMs, periods, unfiledRows, error } = value;
  if (typeof size !== 'number' || typeof mtimeMs !== 'number' || !isStringRecord(periods)) return null;
  const parsed: Record<string, FocusFilePeriod> = {};
  for (const [period, entry] of Object.entries(periods)) {
    if (!/^\d{4}-\d{2}$/.test(period) || !isStringRecord(entry)) return null;
    const { rows, currencies } = entry;
    if (typeof rows !== 'number' || !Array.isArray(currencies)) return null;
    parsed[period] = { rows, currencies: currencies.filter((c): c is string => typeof c === 'string') };
  }
  return {
    size,
    mtimeMs,
    periods: parsed,
    unfiledRows: typeof unfiledRows === 'number' ? unfiledRows : 0,
    ...(typeof error === 'string' ? { error, notFocus: true } : {}),
  };
}

/** The kept answers for `folder`, or none: a file that is missing, unreadable,
 *  of another version or about another folder only costs a fresh read of each
 *  file. */
async function loadIndex(indexPath: string, folder: string): Promise<FocusIndex> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(indexPath, 'utf-8'));
  } catch {
    return {};
  }
  if (!isStringRecord(parsed) || parsed['version'] !== INDEX_VERSION || parsed['folder'] !== folder) return {};
  const files = parsed['files'];
  if (!isStringRecord(files)) return {};
  const index: Record<string, IndexedFile> = {};
  for (const [relPath, value] of Object.entries(files)) {
    const file = parseIndexedFile(value);
    if (file !== null) index[relPath] = file;
  }
  return index;
}

async function saveIndex(indexPath: string, folder: string, index: FocusIndex): Promise<void> {
  await mkdir(dirname(indexPath), { recursive: true });
  // Written beside its target and renamed over it, so a reader never sees a
  // half-written file; unique, so two listings at once don't share one.
  const tmp = `${indexPath}.${randomUUID()}.tmp`;
  try {
    const kept = Object.fromEntries(Object.entries(index).filter(([, file]) => file.error === undefined || file.notFocus === true));
    await writeFile(tmp, JSON.stringify({ version: INDEX_VERSION, folder, files: kept }), 'utf-8');
    await rename(tmp, indexPath);
  } catch (err: unknown) {
    await rm(tmp, { force: true }).catch(() => { /* best effort */ });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// The listing
// ---------------------------------------------------------------------------

export interface FocusFolderPeriod {
  readonly period: string;
  readonly rows: number;
  /** The files holding rows of this period, in listing order. */
  readonly files: readonly FocusFolderFile[];
  readonly currencies: readonly string[];
}

export interface FocusFolderListing {
  /** Newest first. */
  readonly periods: readonly FocusFolderPeriod[];
  /** One entry per (period, file) pair, keyed `billing_period=YYYY-MM/<file>`. */
  readonly entries: readonly ManifestFileEntry[];
  /** Files found, before any was set aside. */
  readonly fileCount: number;
  /** What a user should know about the folder, one sentence each: files left
   *  out and why, runs superseded, rows that could not be filed. */
  readonly issues: readonly string[];
}

export interface FocusFolderListOptions {
  readonly folder: string;
  readonly readRows: FocusRowReader;
  /** Where the per-file answers are kept between listings. Absent (the setup
   *  wizard, before the provider exists), every file is read. */
  readonly indexPath?: string | undefined;
  /** True for a failure that says nothing about the file being read (the
   *  query engine stopped, the query was cancelled): it fails the listing. */
  readonly isEngineFailure?: ((err: unknown) => boolean) | undefined;
  /** Files asked at once (default 4). Each is a DuckDB call in flight, which
   *  holds a thread of its process's libuv pool: a caller whose `readRows`
   *  runs them on one connection gains nothing past 1, since the connection
   *  runs them one after the other while each holds its thread. */
  readonly probeConcurrency?: number | undefined;
}

/** Where a provider's per-file answers are kept. */
export function focusIndexPath(dataDir: string, provider: ProviderName): string {
  return join(providerMetaDir(dataDir, provider), INDEX_FILE);
}

/** The key a file is listed under for one of its periods. The file's path is
 *  one segment, so the partition folder stays the key's last folder, which is
 *  where `parsePartition` reads the period. */
export function focusFolderKey(period: string, relPath: string): string {
  return `billing_period=${period}/${encodeURIComponent(relPath)}`;
}

function digest(parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}

/** Files read at once while indexing, unless the caller says otherwise: each
 *  is one scan of one file, and one DuckDB call in flight. */
const DEFAULT_PROBE_CONCURRENCY = 4;

/** What follows a file's path in the issue that says why it was left out. */
const FILE_LEFT_OUT = ' is left out: ';

async function probeAll(
  files: readonly FocusFolderFile[],
  known: FocusIndex,
  readRows: FocusRowReader,
  isEngineFailure: (err: unknown) => boolean,
  concurrency: number,
): Promise<{ index: Record<string, IndexedFile>; probed: number }> {
  const index: Record<string, IndexedFile> = {};
  const pending: FocusFolderFile[] = [];
  for (const file of files) {
    const kept = known[file.relPath];
    if (kept?.size === file.size && kept.mtimeMs === file.mtimeMs) {
      index[file.relPath] = kept;
    } else {
      pending.push(file);
    }
  }
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const file = pending[next++];
      if (file === undefined) return;
      index[file.relPath] = await probeFile(file, readRows, isEngineFailure);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, Math.floor(concurrency)), pending.length) }, worker));
  return { index, probed: pending.length };
}

/**
 * What a FOCUS folder holds, by billing period.
 *
 * Throws `FocusFolderError` for a folder that can't be walked. A folder with
 * no usable file lists no period: its `issues` say why.
 */
export async function listFocusFolder(options: FocusFolderListOptions): Promise<FocusFolderListing> {
  const { folder, readRows, indexPath } = options;
  const scan = await scanFocusFolder(folder);
  const known = indexPath === undefined ? {} : await loadIndex(indexPath, folder);
  const { index, probed } = await probeAll(
    scan.files,
    known,
    readRows,
    options.isEngineFailure ?? ((): boolean => false),
    options.probeConcurrency ?? DEFAULT_PROBE_CONCURRENCY,
  );
  if (indexPath !== undefined && (probed > 0 || Object.keys(known).length !== scan.files.length)) {
    // Best effort: without it the next listing reads the files again.
    await saveIndex(indexPath, folder, index).catch((err: unknown) => {
      logger.warn(`Could not save the FOCUS folder index: ${firstLine(err)}`);
    });
  }

  const issues: string[] = [];
  if (scan.supersededRuns.length > 0) {
    issues.push(`${plural(scan.supersededRuns.length, 'earlier export run')} left out: only the latest run of each date range is read.`);
  }

  const byPeriod = new Map<string, { rows: number; files: FocusFolderFile[]; currencies: Set<string> }>();
  let unfiledRows = 0;
  for (const file of scan.files) {
    const indexed = index[file.relPath];
    if (indexed === undefined) continue;
    if (indexed.error !== undefined) {
      issues.push(`${file.relPath}${FILE_LEFT_OUT}${indexed.error}.`);
      continue;
    }
    unfiledRows += indexed.unfiledRows;
    for (const [period, held] of Object.entries(indexed.periods)) {
      const group = byPeriod.get(period) ?? { rows: 0, files: [], currencies: new Set<string>() };
      byPeriod.set(period, group);
      group.rows += held.rows;
      group.files.push(file);
      for (const currency of held.currencies) group.currencies.add(currency);
    }
  }
  if (unfiledRows > 0) {
    issues.push(`${plural(unfiledRows, 'row')} left out: no BillingPeriodStart and no ChargePeriodStart to file them under.`);
  }

  const periods: FocusFolderPeriod[] = [...byPeriod.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([period, group]) => ({
      period,
      rows: group.rows,
      files: group.files,
      currencies: [...group.currencies].sort((a, b) => a.localeCompare(b)),
    }));

  const entries: ManifestFileEntry[] = periods.flatMap(({ period, files }) => {
    // Every file's hash carries the period's whole file set: a file added to
    // or removed from the period changes them all, so the period reads as
    // stale. Per-file hashes alone would miss a deleted file.
    const fileSet = digest(files.map(f => f.relPath));
    return files.map((file): ManifestFileEntry => {
      const held = index[file.relPath];
      const fileRows = Object.values(held?.periods ?? {}).reduce((sum, p) => sum + p.rows, 0);
      const periodRows = held?.periods[period]?.rows ?? 0;
      return {
        key: focusFolderKey(period, file.relPath),
        contentHash: `r${String(FOCUS_REWRITE_REVISION)}-${String(file.size)}-${String(file.mtimeMs)}-${fileSet}`,
        // A file spanning periods counts toward each by its share of rows.
        size: fileRows === 0 ? 0 : Math.round(file.size * (periodRows / fileRows)),
      };
    });
  });

  return { periods, entries, fileCount: scan.files.length, issues };
}

/** A folder's listing as the object store the inventory lists. `bucket` is
 *  the folder; there is no prefix and nothing to download. */
export function createFocusFolderStore(options: {
  readonly dataDir: string;
  readonly providerName: ProviderName;
  readonly readRows: FocusRowReader;
  readonly isEngineFailure?: ((err: unknown) => boolean) | undefined;
  readonly probeConcurrency?: number | undefined;
}): ObjectStoreHandle {
  return {
    listFiles: async (folder: string): Promise<ManifestFileEntry[]> => {
      const listing = await listFocusFolder({
        folder,
        readRows: options.readRows,
        indexPath: focusIndexPath(options.dataDir, options.providerName),
        isEngineFailure: options.isEngineFailure,
        probeConcurrency: options.probeConcurrency,
      });
      if (listing.periods.length === 0) {
        // Why a file was left out, before a note about the folder as a whole
        // (earlier export runs set aside), which explains no empty listing.
        const why = listing.issues.find(issue => issue.includes(FILE_LEFT_OUT))
          ?? listing.issues[0]
          ?? (listing.fileCount === 0 ? 'It holds no .parquet, .csv or .csv.gz file.' : 'None of its files has a row to file under a billing period.');
        throw new FocusFolderError(`No FOCUS data found in ${folder}. ${why}`);
      }
      return [...listing.entries];
    },
    downloadFile: () => Promise.reject(new Error('A FOCUS folder is read in place: there is nothing to download')),
  };
}
