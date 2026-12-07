import { join } from 'node:path';
import { logger } from '../logger/logger.js';
import type { ProviderName } from '../types/branded.js';
import { canonicalizeFocusFiles, createOwnedConnection, GENERIC_FOCUS_DIALECT, readRows } from './focus-canonicalize.js';
import type { CanonicalizeConnection, FocusFileFormat } from './focus-canonicalize.js';
import { mergeFocusAccountNames } from './focus-account-names.js';
import { focusIndexPath, listFocusFolder } from './focus-folder.js';
import type { FocusFolderPeriod } from './focus-folder.js';
import { installPeriodDir } from './install-period.js';
import type { ManifestFileEntry } from './manifest.js';
import { providerRawDir } from './provider-paths.js';
import type { ProgressCallback } from './s3-client.js';
import { parsePartition, saveEtags } from './sync-utils.js';
import { getRawDirPrefix } from './tiers.js';

/** A FOCUS folder's sync is the other providers' with the download left out:
 *  the files are already on this computer, so each requested billing period is
 *  rewritten straight from them into `raw/daily-YYYY-MM/`
 *  (`focus-canonicalize.ts`) and its etags recorded.
 *
 *  The request names periods, not files. Its keys are the virtual ones the
 *  inventory listed (`focus-folder.ts`), and they can arrive from the renderer
 *  unvalidated, so only the period is read off each. Which files hold a
 *  period's rows is decided here, from a listing of the folder made now. */

export interface FocusFolderSyncOptions {
  /** The folder holding the FOCUS files (the provider's `sync.daily.bucket`). */
  readonly folder: string;
  readonly providerName: ProviderName;
  readonly dataDir: string;
  /** The (period, file) entries to bring up to date, as the inventory listed
   *  them. */
  readonly files: readonly ManifestFileEntry[];
  readonly onProgress?: ProgressCallback | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Reuse an open connection instead of creating an instance. Tests pass
   *  one; the sync worker lets the module manage its own. */
  readonly connection?: CanonicalizeConnection | undefined;
}

const TIER = 'daily';

/** A DuckDB failure that says nothing about the file being read: the engine
 *  ran out of memory, was interrupted, or broke. The error's first words are
 *  DuckDB's own exception type. */
const ENGINE_FAILURE_TYPE = /^(?:Out of Memory|INTERRUPT|FATAL|INTERNAL) Error/i;
/** What every statement answers once a fatal error has closed the database. */
const DATABASE_INVALIDATED = /database has been invalidated/i;

/** Whether a failure while a file was asked for its periods must fail the
 *  sync. Leaving the file out would rewrite its periods without its rows and
 *  record them as up to date. */
export function isFocusSyncEngineFailure(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) return true;
  const message = err instanceof Error ? err.message : String(err);
  return ENGINE_FAILURE_TYPE.test(message) || DATABASE_INVALIDATED.test(message);
}

/** At most this many folder issues go to the sync log in full. */
const MAX_LOGGED_ISSUES = 20;

function requestedPeriods(files: readonly ManifestFileEntry[]): string[] {
  const periods = new Set<string>();
  for (const file of files) {
    const period = parsePartition(file.key, TIER)?.period;
    if (period !== undefined) periods.add(period);
  }
  return [...periods].sort((a, b) => a.localeCompare(b));
}

interface PeriodResult {
  readonly rows: number;
  readonly currencies: readonly string[];
  readonly accountNames: ReadonlyMap<string, string>;
}

/** One output file per format the period's files come in: a Parquet file and
 *  a CSV can't be read in one statement, and each rewrite is typed alike, so
 *  the two outputs read together. */
async function rewritePeriod(conn: CanonicalizeConnection, period: FocusFolderPeriod, tmpDir: string): Promise<PeriodResult> {
  const formats: readonly FocusFileFormat[] = ['parquet', 'csv'];
  let rows = 0;
  const currencies = new Set<string>();
  const accountNames = new Map<string, string>();
  let part = 0;
  for (const format of formats) {
    const files = period.files.filter(f => f.format === format).map(f => f.absPath);
    if (files.length === 0) continue;
    const result = await canonicalizeFocusFiles({
      files,
      format,
      outputPath: join(tmpDir, `part-${String(part)}.parquet`),
      dialect: GENERIC_FOCUS_DIALECT,
      period: period.period,
      connection: conn,
    });
    part += 1;
    rows += result.rows;
    for (const currency of result.currencies) currencies.add(currency);
    for (const [id, name] of result.accountNames) accountNames.set(id, name);
  }
  return { rows, currencies: [...currencies], accountNames };
}

/** Says, once per sync, what currency the folder bills in when that is not
 *  the US dollar alone. A folder's amounts are kept as billed: FOCUS carries
 *  no exchange rate, so the app cannot convert them the way it does a
 *  provider whose export has one (`USD_RATE_COLUMN`). One currency is shown
 *  as it is and only worth a line; several in one folder add up to a total
 *  in no currency, which is worth a warning. */
function reportCurrencies(providerName: ProviderName, currencies: ReadonlySet<string>): void {
  const sorted = [...currencies].sort((a, b) => a.localeCompare(b));
  const [only] = sorted;
  if (only === undefined || (sorted.length === 1 && only === 'USD')) return;
  if (sorted.length === 1) {
    logger.info(`${String(providerName)} is billed in ${only}. Its amounts are kept as billed.`);
    return;
  }
  logger.warn(
    `${String(providerName)} holds amounts in ${sorted.join(', ')}. They are kept as billed and cannot be converted: `
    + `a total adds them as they are.`,
  );
}

export async function syncFocusFolderPeriods(
  options: FocusFolderSyncOptions,
): Promise<{ filesDownloaded: number; rowsProcessed: number }> {
  const { folder, providerName, dataDir, onProgress } = options;
  const periods = requestedPeriods(options.files);
  // Nothing usable: fail loudly rather than return a sync of zero files that
  // the caller would stamp 'completed'.
  if (periods.length === 0 && options.files.length > 0) {
    throw new Error(`None of the ${String(options.files.length)} requested file(s) names a billing period; nothing was read.`);
  }

  // One connection for the whole sync: the listing and every period's rewrite
  // use it. A caller-supplied one belongs to the caller.
  const owned = options.connection === undefined ? await createOwnedConnection() : null;
  const conn = options.connection ?? owned?.connection;
  if (conn === undefined) throw new Error('No DuckDB connection for the FOCUS folder sync');

  try {
    const listing = await listFocusFolder({
      folder,
      readRows: (sql, columns) => readRows(conn, sql, columns.length),
      indexPath: focusIndexPath(dataDir, providerName),
      isEngineFailure: err => isFocusSyncEngineFailure(err, options.signal),
      // One connection runs one statement at a time: asking several files at
      // once would only hold a libuv thread of this process per waiting one.
      probeConcurrency: 1,
    });
    for (const issue of listing.issues.slice(0, MAX_LOGGED_ISSUES)) logger.warn(`${String(providerName)}: ${issue}`);
    if (listing.issues.length > MAX_LOGGED_ISSUES) {
      logger.warn(`${String(providerName)}: ${String(listing.issues.length - MAX_LOGGED_ISSUES)} more file(s) left out`);
    }

    const rawDir = providerRawDir(dataDir, providerName);
    const filesRead = new Set<string>();
    const currencies = new Set<string>();
    // Periods are read oldest first, so the name kept is the newest one.
    const accountNames = new Map<string, string>();
    /** Requested periods the folder no longer holds a row of. */
    const gone: string[] = [];
    let done = 0;
    let totalRows = 0;

    for (const periodName of periods) {
      if (options.signal?.aborted) break;
      const period = listing.periods.find(p => p.period === periodName);
      if (period === undefined) {
        logger.warn(`Skipping ${periodName}: no file in ${folder} holds a row of it any more`);
        gone.push(periodName);
        continue;
      }
      // "repartitioning" is the phase the UI renders as the processing step,
      // which is all a folder's sync is. Both numbers are periods.
      onProgress?.({ phase: 'repartitioning', filesTotal: periods.length, filesDone: done });
      logger.info(`Reading ${periodName} from ${String(period.files.length)} file(s)`);

      const result = await installPeriodDir(rawDir, `${getRawDirPrefix(TIER)}-${periodName}`, tmpDir => rewritePeriod(conn, period, tmpDir));
      // Etags last: they are the "this period is up to date" record, so they
      // are written only once the period is installed. They come from this
      // sync's own listing, which is what the rewrite read.
      const periodPrefix = `billing_period=${periodName}/`;
      await saveEtags(dataDir, providerName, TIER, periodName, listing.entries.filter(e => e.key.startsWith(periodPrefix)));

      for (const file of period.files) filesRead.add(file.relPath);
      for (const currency of result.currencies) currencies.add(currency);
      for (const [id, name] of result.accountNames) accountNames.set(id, name);
      totalRows += result.rows;
      done += 1;
      logger.info(`Read ${periodName}: ${String(result.rows)} rows`);
    }

    // Nothing installable in the whole request: fail loudly instead of
    // reporting a successful sync of zero files.
    if (gone.length > 0 && gone.length === periods.length) {
      throw new Error(`None of the requested billing periods (${gone.join(', ')}) is in ${folder} any more; nothing was read.`);
    }

    // A display aid: a names file that can't be written fails no sync.
    await mergeFocusAccountNames(dataDir, providerName, accountNames).catch((err: unknown) => {
      logger.warn(`${String(providerName)}: account names not saved (${err instanceof Error ? err.message : String(err)})`);
    });
    reportCurrencies(providerName, currencies);
    onProgress?.({ phase: 'done', filesTotal: periods.length, filesDone: periods.length });
    logger.info(`FOCUS folder sync complete: ${String(filesRead.size)} file(s) across ${String(done)} period(s), ${String(totalRows)} rows`);
    return { filesDownloaded: filesRead.size, rowsProcessed: totalRows };
  } finally {
    owned?.close();
  }
}
