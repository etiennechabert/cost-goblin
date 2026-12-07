import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isStringRecord } from '../utils/json.js';
import { logger } from '../logger/logger.js';
import type { ProviderName } from '../types/branded.js';
import type { ProviderConfig } from '../types/config.js';
import type { ManifestFileEntry } from './manifest.js';
import { providerEtagPath, providerRawDir } from './provider-paths.js';
import type { ExpectedDataType } from './tiers.js';
import { getRawDirPrefix } from './tiers.js';

/**
 * Bucket location for one provider's tier. Shared by manual and background
 * sync so both resolve buckets identically.
 *
 * The `gcp` arm is checked first and deliberately does NOT take the AWS
 * fallback below (`hourly ?? daily`). An unconfigured GCP hourly tier means
 * the exporter is not publishing that grain at all, so falling back would sync
 * rolled-up daily rows into `raw/hourly-*` — the intraday views would then
 * render one flat 24-hour block per day and look like a data bug rather than a
 * missing configuration.
 */
export function resolveBucketPath(provider: ProviderConfig, tier: ExpectedDataType): string {
  if (provider.type === 'focus') {
    // One tier, and its "bucket" is the folder: rows of any grain are read
    // into `raw/daily-*`.
    if (tier !== 'daily') {
      throw new Error(`Provider "${provider.name}" is a folder of FOCUS files, which has a daily tier only`);
    }
    return provider.sync.daily.bucket;
  }
  if (provider.type === 'gcp') {
    if (tier === 'cost-optimization') {
      throw new Error(`Provider "${provider.name}" is a GCP billing export, which has no Cost Optimization Hub analogue`);
    }
    if (tier === 'hourly') {
      const hourlyBucket = provider.sync.hourly?.bucket;
      if (hourlyBucket === undefined) {
        throw new Error(`Provider "${provider.name}" has no sync.hourly bucket — set TIERS=daily,hourly on the exporter and add sync.hourly to the provider`);
      }
      return hourlyBucket;
    }
    return provider.sync.daily.bucket;
  }
  if (tier === 'hourly') {
    return provider.sync.hourly?.bucket ?? provider.sync.daily.bucket;
  }
  if (tier === 'cost-optimization') {
    const costOptBucket = provider.sync.costOptimization?.bucket;
    if (costOptBucket === undefined) throw new Error('Cost optimization not configured');
    return costOptBucket;
  }
  return provider.sync.daily.bucket;
}

/**
 * Lists YYYY-MM period directories on disk for one provider's tier. Used by
 * query handlers to intersect a date range's required months with what's
 * actually been synced — DuckDB's read_parquet errors on glob patterns that
 * match zero files, so missing months must be filtered out before query time.
 */
export async function listLocalMonths(dataDir: string, provider: ProviderName, tier: string): Promise<string[]> {
  const prefix = getRawDirPrefix(tier);
  const rawDir = providerRawDir(dataDir, provider);
  let entries: string[];
  try {
    entries = await readdir(rawDir);
  } catch {
    return [];
  }
  const candidates = entries.flatMap(entry => {
    if (!entry.startsWith(`${prefix}-`)) return [];
    const period = entry.slice(prefix.length + 1).slice(0, 7);
    return /^\d{4}-\d{2}$/.test(period) ? [{ entry, period }] : [];
  });
  // Must contain at least one .parquet — otherwise DuckDB errors on the
  // glob. Empty dirs can linger after interrupted downloads or partial
  // deletes; silently skip them.
  const populated = await Promise.all(candidates.map(async ({ entry }) => {
    try {
      const files = await readdir(join(rawDir, entry));
      return files.some(f => f.endsWith('.parquet'));
    } catch {
      return false; // dir vanished mid-scan
    }
  }));
  const months = new Set(candidates.filter((_, i) => populated[i] === true).map(c => c.period));
  return [...months].sort((a, b) => a.localeCompare(b));
}

// AWS Data Exports partition the delivery by billing period. FOCUS 1.2
// exports use lowercase `billing_period=YYYY-MM`. The match is deliberately
// case-SENSITIVE: CUR 2.0 used uppercase `BILLING_PERIOD=`, and a bucket
// still holding a leftover CUR subtree next to the FOCUS export must not
// have both grouped into one period (that would sync mixed-schema files
// into the same local dir). CUR-era keys are simply invisible.
export function extractPeriod(key: string): string {
  const billingMatch = /billing_period=(\d{4}-\d{2})/.exec(key);
  if (billingMatch?.[1] !== undefined) return billingMatch[1];
  const dateMatch = /date=(\d{4}-\d{2})-\d{2}/.exec(key);
  return dateMatch?.[1] ?? 'unknown';
}

export function extractPeriodPrefix(key: string): string {
  const billingMatch = /^(.*billing_period=\d{4}-\d{2}\/)/.exec(key);
  if (billingMatch?.[1] !== undefined) return billingMatch[1];
  const dateMatch = /^(.*date=\d{4}-\d{2}-\d{2}\/)/.exec(key);
  return dateMatch?.[1] ?? '';
}

export function extractDate(key: string): string | undefined {
  const match = /date=(\d{4}-\d{2}-\d{2})/.exec(key);
  return match?.[1];
}

/** Where one listed Parquet key sits in its export's partition layout. */
export type Partition =
  | { readonly kind: 'billing-period'; readonly prefix: string; readonly period: string }
  | { readonly kind: 'date'; readonly prefix: string; readonly period: string; readonly date: string };

const BILLING_PERIOD_SEGMENT = /^billing_period=(\d{4}-\d{2})$/;
const DATE_SEGMENT = /^date=((\d{4}-\d{2})-\d{2})$/;

/** The partition folder each tier expects, for user-facing messages. */
export function partitionFolderLabel(tier: ExpectedDataType): string {
  return tier === 'cost-optimization' ? 'date=YYYY-MM-DD/' : 'billing_period=YYYY-MM/';
}

/**
 * Reads a key's partition from its LAST folder segment — never the file name,
 * never a substring. The returned `prefix` is the folder `aws s3 sync` mirrors,
 * so it must be a whole partition folder: the substring matchers above let
 * `date=2026-01-01_part-0.parquet` produce a period with an empty prefix, which
 * collapsed the sync source to the bucket root.
 *
 *  - daily / hourly: exactly lowercase `billing_period=YYYY-MM`. No `date=`
 *    fallback, and CUR-era uppercase `BILLING_PERIOD=` stays invisible (see
 *    `extractPeriod`).
 *  - cost-optimization: exactly `date=YYYY-MM-DD`; the period is its YYYY-MM.
 *
 * `prefix` is every segment up to and including the partition folder, plus `/`.
 */
export function parsePartition(key: string, tier: ExpectedDataType): Partition | null {
  const segments = key.split('/');
  const fileName = segments.at(-1);
  const folder = segments.at(-2);
  if (fileName === undefined || fileName.length === 0 || folder === undefined) return null;
  const prefix = `${segments.slice(0, -1).join('/')}/`;

  if (tier === 'cost-optimization') {
    const match = DATE_SEGMENT.exec(folder);
    const date = match?.[1];
    const period = match?.[2];
    if (date === undefined || period === undefined) return null;
    return { kind: 'date', prefix, period, date };
  }

  const period = BILLING_PERIOD_SEGMENT.exec(folder)?.[1];
  if (period === undefined) return null;
  return { kind: 'billing-period', prefix, period };
}

/** A partition folder of either tier family: `billing_period=YYYY-MM` or
 *  `date=YYYY-MM-DD`, exactly (the folders `parsePartition` accepts). */
export function isPartitionFolderName(name: string): boolean {
  return BILLING_PERIOD_SEGMENT.test(name) || DATE_SEGMENT.test(name);
}

/**
 * Whether a key was delivered by an AWS Data Export whose File versioning is
 * "Create new data export file" (`CREATE_NEW_REPORT`). That mode writes every
 * refresh into its own folder below the partition —
 * `data/billing_period=YYYY-MM/<timestamp>-<execution-id>/<file>` — so
 * `parsePartition` rejects the key and sync never reads it. Only the folder's
 * position is checked: AWS does not document its exact spelling.
 */
export function isCreateNewDeliveryKey(key: string, tier: ExpectedDataType): boolean {
  const segments = key.split('/');
  const fileName = segments.at(-1);
  const deliveryFolder = segments.at(-2);
  const partitionFolder = segments.at(-3);
  if (fileName === undefined || fileName.length === 0 || deliveryFolder === undefined || deliveryFolder.length === 0 || partitionFolder === undefined) return false;
  const partition = tier === 'cost-optimization' ? DATE_SEGMENT : BILLING_PERIOD_SEGMENT;
  return partition.test(partitionFolder) && !partition.test(deliveryFolder);
}

export function groupByPeriod(files: readonly ManifestFileEntry[]): Map<string, ManifestFileEntry[]> {
  const groups = new Map<string, ManifestFileEntry[]>();
  for (const file of files) {
    const period = extractPeriod(file.key);
    const existing = groups.get(period);
    if (existing === undefined) {
      groups.set(period, [file]);
    } else {
      existing.push(file);
    }
  }
  return groups;
}

const AWS_UNIT_BYTES: Record<string, number> = {
  B: 1,
  KiB: 1024,
  MiB: 1024 * 1024,
  GiB: 1024 * 1024 * 1024,
  TiB: 1024 * 1024 * 1024 * 1024,
};

/**
 * Parses an `aws s3 sync` "Completed" progress line into byte counts. Format
 * varies — typical shape: `Completed 203.6 MiB/404.2 MiB (3.0 MiB/s) with 7
 * file(s) remaining`. Returns null when the line is in a form without
 * total-known byte counts (e.g. `Completed N file(s) ...`), so callers can
 * leave the previous numbers in place.
 */
export function parseAwsCompletedBytes(line: string): { bytesDone: number; bytesTotal: number } | null {
  const match = /^Completed\s+([\d.]+)\s+(B|KiB|MiB|GiB|TiB)\/([\d.]+)\s+(B|KiB|MiB|GiB|TiB)\b/.exec(line);
  if (match === null) return null;
  const [, doneNum, doneUnit, totalNum, totalUnit] = match;
  if (doneNum === undefined || doneUnit === undefined || totalNum === undefined || totalUnit === undefined) return null;
  const doneFactor = AWS_UNIT_BYTES[doneUnit];
  const totalFactor = AWS_UNIT_BYTES[totalUnit];
  if (doneFactor === undefined || totalFactor === undefined) return null;
  const bytesDone = Number.parseFloat(doneNum) * doneFactor;
  const bytesTotal = Number.parseFloat(totalNum) * totalFactor;
  if (!Number.isFinite(bytesDone) || !Number.isFinite(bytesTotal) || bytesTotal <= 0) return null;
  return { bytesDone, bytesTotal };
}

/**
 * Parses a sync-etags JSON file. Returns an empty record on any malformed input.
 * Shape: `{ [period: string]: { [fileKey: string]: contentHash } }`
 */
export function parseEtagsJson(raw: string): Record<string, Record<string, string>> {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch {
    logger.warn('Failed to parse sync-etags JSON — will re-download all files', { rawLength: raw.length });
    return {};
  }
  if (!isStringRecord(parsed)) {
    logger.warn('sync-etags JSON is not a valid object — will re-download all files');
    return {};
  }

  const result: Record<string, Record<string, string>> = {};
  for (const [period, periodEtags] of Object.entries(parsed)) {
    if (!isStringRecord(periodEtags)) continue;
    const stringEtags: Record<string, string> = {};
    for (const [key, hash] of Object.entries(periodEtags)) {
      if (typeof hash === 'string') stringEtags[key] = hash;
    }
    result[period] = stringEtags;
  }
  return result;
}

type EtagSidecar = Record<string, Record<string, string>>;

function hasErrnoCode(err: unknown, codes: readonly string[]): boolean {
  return err instanceof Error && 'code' in err && typeof err.code === 'string' && codes.includes(err.code);
}

// A Windows antivirus, indexer or backup tool can briefly hold the sidecar or
// a just-written temp file (EPERM/EACCES/EBUSY on open or rename), and a busy
// process can momentarily run out of descriptors (EMFILE). Those are retried
// with backoff; anything else, or one that outlasts the backoff, propagates.
const TRANSIENT_FS_ERRORS: readonly string[] = ['EPERM', 'EACCES', 'EBUSY', 'EMFILE'];
const TRANSIENT_RETRY_DELAYS_MS: readonly number[] = [25, 50, 100, 200, 400, 800];

async function retryTransient<T>(op: () => Promise<T>, attempt = 0): Promise<T> {
  try {
    return await op();
  } catch (err: unknown) {
    const delayMs = TRANSIENT_RETRY_DELAYS_MS[attempt];
    if (delayMs === undefined || !hasErrnoCode(err, TRANSIENT_FS_ERRORS)) throw err;
    await sleep(delayMs);
    return retryTransient(op, attempt + 1);
  }
}

/**
 * Run a local read, retrying transient failures. Resolves null when the path
 * doesn't exist (ENOENT) — the only failure that means "nothing there yet";
 * anything else rejects. Reading any other failure as "nothing there" is what
 * turns one EMFILE into a whole retention window re-downloaded.
 */
export async function ifExists<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await retryTransient(read);
  } catch (err: unknown) {
    if (hasErrnoCode(err, ['ENOENT'])) return null;
    throw err;
  }
}

/**
 * Local state the sync depends on (the etag sidecar, the downloaded periods)
 * exists but couldn't be read. Callers surface it rather than fall back: the
 * fallbacks read "unreadable" as "absent", which reports every period stale or
 * missing (auto-sync re-downloads them all) or, in the imported-snapshot
 * fallback, every local month as up to date.
 *
 * The message names no path: the credential classifiers match on message text,
 * and the data dir holds user-chosen names ('credentials-audit' is a valid
 * workspace). The fs error, path included, is the `cause`.
 */
export class LocalSyncStateError extends Error {
  constructor(what: string, cause: unknown) {
    const code = cause instanceof Error && 'code' in cause && typeof cause.code === 'string' ? cause.code : 'unexpected error';
    super(`Could not read ${what} (${code}). Check that CostGoblin's data folder is readable, then retry.`, { cause });
    this.name = 'LocalSyncStateError';
  }
}

/** Raw sidecar text, or null when there is none yet. Only ENOENT means that:
 *  reading any other failure as an empty sidecar would rewrite it with just
 *  the caller's change and turn every other period stale. */
function readEtagSidecarRaw(etagPath: string): Promise<string | null> {
  return ifExists(() => readFile(etagPath, 'utf-8'));
}

/**
 * One tier's saved etags, as `saveEtags` recorded them — `{}` for a tier with
 * no sidecar yet. Transient read failures are retried; any other rejects with a
 * `LocalSyncStateError` (see there for why reading it as `{}` is wrong).
 * Unparseable contents still read as `{}` (`parseEtagsJson`): writes are
 * atomic, so that is lasting corruption, which re-verifying every period heals.
 */
export async function readEtags(
  dataDir: string,
  providerName: ProviderName,
  tier: ExpectedDataType,
): Promise<EtagSidecar> {
  let raw: string | null;
  try {
    raw = await readEtagSidecarRaw(providerEtagPath(dataDir, providerName, tier));
  } catch (err: unknown) {
    throw new LocalSyncStateError(`the saved ${tier} sync state`, err);
  }
  return raw === null ? {} : parseEtagsJson(raw);
}

/** Whether this tier has ever been synced from S3 (its etag file exists). An
 *  imported snapshot has raw Parquet on disk but no etag file, so this cleanly
 *  separates "AWS configured and synced before" from "imported, no AWS" — the
 *  former should surface credential errors, the latter falls back silently.
 *  Only a missing etag file means "never synced". A check that fails for any
 *  other reason counts as synced: the caller is holding a credential failure,
 *  and "never synced" would hide it behind local data. */
export async function hasSyncedTier(
  dataDir: string,
  providerName: ProviderName,
  tier: ExpectedDataType = 'daily',
): Promise<boolean> {
  try {
    await stat(providerEtagPath(dataDir, providerName, tier));
    return true;
  } catch (err: unknown) {
    if (hasErrnoCode(err, ['ENOENT'])) return false;
    logger.warn(`Could not check whether the ${tier} tier was synced before — counting it as synced`, {
      provider: String(providerName),
      error: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}

// A writer that dies between writing its temp file and renaming it (the sync
// worker dies with the app; a crash) never reaches its cleanup, and the temp's
// random name is never reused, so sweep them. A live update's temp is
// milliseconds old: an hour is far past anything still in flight.
const STALE_TEMP_AGE_MS = 60 * 60 * 1000;

async function sweepStaleTemps(etagPath: string): Promise<void> {
  const dir = dirname(etagPath);
  const prefix = `${basename(etagPath)}.`;
  const names = await readdir(dir).catch((): string[] => []);
  const cutoff = Date.now() - STALE_TEMP_AGE_MS;
  await Promise.all(names
    .filter(name => name.startsWith(prefix) && name.endsWith('.tmp'))
    .map(async (name) => {
      const tmpPath = join(dir, name);
      const info = await stat(tmpPath).catch(() => null);
      if (info !== null && info.mtimeMs < cutoff) {
        await rm(tmpPath, { force: true }).catch(() => { /* best effort */ });
      }
    }));
}

/** Times one update re-applies itself to a sidecar another thread replaced
 *  underneath it before giving up. Committing anyway would overwrite that
 *  thread's change with a merge onto a stale read. */
const MAX_REMERGES = 5;

/** One sidecar update in flight: where it writes, and what it has spent. */
interface SidecarUpdate {
  readonly etagPath: string;
  readonly tmpPath: string;
  readonly mutate: (etags: EtagSidecar) => EtagSidecar | null;
  tmpWritten: boolean;
  remerges: number;
  renameRetries: number;
}

async function replaceEtagSidecar(
  etagPath: string,
  mutate: (etags: EtagSidecar) => EtagSidecar | null,
): Promise<void> {
  await sweepStaleTemps(etagPath);
  const update: SidecarUpdate = {
    etagPath,
    // Beside the sidecar so the rename never crosses a filesystem; unique so
    // two threads' updates never share one.
    tmpPath: `${etagPath}.${randomUUID()}.tmp`,
    mutate,
    tmpWritten: false,
    remerges: 0,
    renameRetries: 0,
  };
  try {
    await applyAndCommit(update, await readEtagSidecarRaw(etagPath));
  } finally {
    if (update.tmpWritten) await rm(update.tmpPath, { force: true }).catch(() => { /* best effort */ });
  }
}

/** Applies the change to the sidecar as read (`raw`), writes the result to the
 *  temp file, and commits it. */
async function applyAndCommit(update: SidecarUpdate, raw: string | null): Promise<void> {
  const next = update.mutate(raw === null ? {} : parseEtagsJson(raw));
  if (next === null) return;
  update.tmpWritten = true;
  // Flushed, so the rename can't reach the disk before the data does and leave
  // a power cut with a renamed but empty sidecar.
  await retryTransient(() => writeFile(update.tmpPath, JSON.stringify(next, null, 2), { flush: true }));
  await commitIfUnchanged(update, raw);
}

/** Renames the temp over the sidecar, re-reading the sidecar before every
 *  attempt (backoff retries too): if another thread replaced it since `raw`
 *  was read, the change is re-applied to that version rather than overwrite it. */
async function commitIfUnchanged(update: SidecarUpdate, raw: string | null): Promise<void> {
  const current = await readEtagSidecarRaw(update.etagPath);
  if (current !== raw) {
    if (update.remerges >= MAX_REMERGES) {
      throw new Error(`${update.etagPath} kept changing during the update; gave up after ${String(MAX_REMERGES)} re-merges`);
    }
    update.remerges++;
    return applyAndCommit(update, current);
  }
  try {
    await rename(update.tmpPath, update.etagPath);
    update.tmpWritten = false;
  } catch (err: unknown) {
    const delayMs = TRANSIENT_RETRY_DELAYS_MS[update.renameRetries];
    if (delayMs === undefined || !hasErrnoCode(err, TRANSIENT_FS_ERRORS)) throw err;
    update.renameRetries++;
    await sleep(delayMs);
    await commitIfUnchanged(update, raw);
  }
}

// Updates to one sidecar run one at a time in this thread, so two can't
// interleave their read-modify-write; different sidecars never wait on each
// other. An entry lives only while updates to its sidecar are queued.
const sidecarChains = new Map<string, Promise<void>>();

/**
 * Read-modify-write one etag sidecar. `mutate` receives the current contents
 * and returns the replacement, or null to leave the file untouched (no write,
 * so a missing sidecar stays missing — `hasSyncedTier` relies on that).
 *
 *  - Strict read: only ENOENT is "no sidecar yet". Transient lock/descriptor
 *    errors are retried briefly; anything else rejects and nothing is written.
 *  - Atomic: the new contents are flushed to a temp file that is renamed over
 *    the sidecar. A writer killed mid-write (the sync worker dies with the app,
 *    a crash, power loss) leaves the previous sidecar intact, never truncated
 *    JSON that `parseEtagsJson` would read as `{}` — the whole tier stale.
 *  - Serialized per sidecar within the calling thread (`sidecarChains`).
 *  - Re-read and merge across threads: before each rename attempt the sidecar
 *    is re-read, and if another thread replaced it meanwhile, `mutate` is
 *    re-applied to that version (giving up after MAX_REMERGES).
 *
 * Remaining window: the two writers — `saveEtags` in the sync worker and
 * `pruneEtagPeriod` on the main thread — don't share a chain, and nothing
 * locks across threads. A replace by the other thread that lands between our
 * last re-read and our rename is still overwritten. That window is a read
 * plus a rename wide (it used to span the whole read-modify-write). A lost
 * save leaves one period stale, so the next sync re-downloads it. A lost prune
 * leaves etags behind for a deleted period: inventory still reports it missing
 * (it checks for the local files first), rollup validation only looks at its
 * own partitions, and the next completed sync of that period overwrites them —
 * only a re-sync of it interrupted mid-period could then read as up to date.
 * A real cross-thread lock (lock files, plus stale-lock recovery for a worker
 * killed while holding one) would cost more than that.
 */
function updateEtagSidecar(
  etagPath: string,
  mutate: (etags: EtagSidecar) => EtagSidecar | null,
): Promise<void> {
  const run = (): Promise<void> => replaceEtagSidecar(etagPath, mutate);
  // Run regardless of whether the previous update settled or rejected; the
  // returned promise carries this update's own outcome to the caller.
  const update = (sidecarChains.get(etagPath) ?? Promise.resolve()).then(run, run);
  sidecarChains.set(etagPath, update);
  const forget = (): void => {
    if (sidecarChains.get(etagPath) === update) sidecarChains.delete(etagPath);
  };
  void update.then(forget, forget);
  return update;
}

/**
 * Record the content hashes of one period's remote files, so the next
 * inventory can tell an up-to-date period from a stale one. Merges into the
 * existing sidecar — other periods' entries are preserved. See
 * `updateEtagSidecar` for the read, write and concurrency guarantees.
 *
 * Shared by both provider sync paths (#517): the sidecar format and the
 * "written only once the period is actually installed" contract are
 * transport-neutral, and a second copy would be a second thing to keep in
 * step with `getPeriodStatus`.
 */
export async function saveEtags(
  dataDir: string,
  providerName: ProviderName,
  tier: string,
  period: string,
  periodFiles: readonly ManifestFileEntry[],
): Promise<void> {
  const etagPath = providerEtagPath(dataDir, providerName, tier);
  await mkdir(dirname(etagPath), { recursive: true });
  const periodEtags: Record<string, string> = {};
  for (const f of periodFiles) {
    periodEtags[f.key] = f.contentHash;
  }
  await updateEtagSidecar(etagPath, (savedEtags) => {
    savedEtags[period] = periodEtags;
    return savedEtags;
  });
}

/**
 * Forget a deleted period's etags: the `period` key and any key under it
 * (`${period}-…`), the same match `deleteLocalPeriodFiles` applies to raw dirs.
 * Writes nothing when no entry matches or the sidecar doesn't exist. The
 * counterpart of `saveEtags`, with the same guarantees.
 */
export async function pruneEtagPeriod(
  dataDir: string,
  providerName: ProviderName,
  tier: ExpectedDataType,
  period: string,
): Promise<void> {
  // A prefix match on a malformed period ('2026') would drop a whole year.
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(period)) {
    throw new Error(`Invalid period "${period}" — expected YYYY-MM or YYYY-MM-DD`);
  }
  await updateEtagSidecar(providerEtagPath(dataDir, providerName, tier), (savedEtags) => {
    const kept = Object.fromEntries(
      Object.entries(savedEtags).filter(([key]) => key !== period && !key.startsWith(`${period}-`)),
    );
    return Object.keys(kept).length === Object.keys(savedEtags).length ? null : kept;
  });
}
