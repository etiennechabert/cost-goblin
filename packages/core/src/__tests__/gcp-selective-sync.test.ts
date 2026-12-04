import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { syncGcpSelectedFiles, parseGcloudCompletedBytes, parseGcloudCopyingKey } from '../sync/gcp-selective-sync.js';
import type { ManifestFileEntry } from '../sync/manifest.js';
import type { SyncProgress } from '../sync/s3-client.js';
import { asProviderName } from '../types/branded.js';

/** Unlike `selective-sync.test.ts`, this suite does NOT mock `node:fs` — the
 *  behaviour worth pinning is the real directory swap: what `raw/` looks like
 *  after a success, an abort, and a canonicalize failure. Only the `gcloud`
 *  subprocess is faked, standing in for bytes landing in the staging dir. */
vi.mock('node:child_process');
vi.mock('../logger/logger.js');

// The suite must not depend on whether the machine running it has gcloud
// installed; individual cases flip this to null to exercise the miss path.
// The two helpers are stubbed to POSIX pass-through shapes so the argv the
// cases inspect stays exactly what the sync layer built.
const { mockFindGcloudCli } = vi.hoisted(() => ({
  mockFindGcloudCli: vi.fn((): string | null => '/mock/trusted/gcloud'),
}));
vi.mock('../sync/trusted-binaries.js', () => ({
  findGcloudCli: mockFindGcloudCli,
  gcloudChildPath: (inherited: string): string => inherited,
  gcloudSpawnShape: (bin: string, args: readonly string[]): { command: string; args: string[]; shell: boolean } =>
    ({ command: bin, args: [...args], shell: false }),
}));

const providerName = asProviderName('gcp-main');

const file = (key: string, hash = 'h', size = 10): ManifestFileEntry => ({ key, contentHash: hash, size });

class MockChildProcess extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;

  kill(): boolean {
    this.killed = true;
    this.emit('close', null, 'SIGTERM');
    return true;
  }
}

/** Write a BigQuery-export-shaped shard where the fake `gcloud` would have
 *  put one, so the canonicalizer downstream has real Parquet to read. */
async function writeBqShard(dir: string, rows: number): Promise<void> {
  // Closed in the `finally` below. A DuckDB instance is a native engine with
  // its own buffer pool; this helper runs on most cases in the file, so
  // leaking one per call left ~10 resident for the life of the vitest worker.
  const instance = await DuckDBInstance.create();
  const conn = await instance.connect();
  try {
    await mkdir(dir, { recursive: true });
    await conn.run(`COPY (
      SELECT
        TIMESTAMPTZ '2026-01-15 08:00:00+00' AS ChargePeriodStart,
        'proj-a' AS SubAccountId, 'Project A' AS SubAccountName,
        CAST(1.5 AS DECIMAL(38,9)) AS BilledCost, CAST(1.5 AS DECIMAL(38,9)) AS EffectiveCost,
        CAST(3.0 AS DECIMAL(38,9)) AS ListCost, CAST(1.5 AS DECIMAL(38,9)) AS ContractedCost,
        'Compute Engine' AS ServiceName, 'Compute' AS ServiceCategory,
        'europe-west1' AS RegionId, '//compute/x' AS ResourceId,
        'Usage' AS ChargeCategory, 'Standard' AS PricingCategory,
        'desc' AS ChargeDescription, CAST(1 AS DECIMAL(38,9)) AS ConsumedQuantity,
        [{'Key': 'team', 'Value': 'platform'}] AS Tags,
        'compute.googleapis.com' AS x_ServiceId
      FROM range(${String(rows)})
    ) TO '${join(dir, 'shard-000000000000.parquet')}' (FORMAT PARQUET)`);
  } finally {
    conn.disconnectSync();
    instance.closeSync();
  }
}

describe('syncGcpSelectedFiles', () => {
  let dataDir: string;
  let mockSpawn: ReturnType<typeof vi.fn<(...args: unknown[]) => unknown>>;

  /** Drive the next spawned process: `onSpawn` receives the destination
   *  directory the CLI was told to write into, so a case can materialize
   *  shards (or not) before signalling completion. */
  function nextProcess(onSpawn: (dest: string) => Promise<void>, exitCode = 0): void {
    mockSpawn.mockImplementationOnce((_bin: unknown, args: unknown) => {
      const proc = new MockChildProcess();
      const argv = Array.isArray(args) ? args.map(String) : [];
      const dest = argv[3] ?? '';
      queueMicrotask(() => {
        void onSpawn(dest).then(() => {
          proc.stderr.emit('data', Buffer.from('Completed files 1/1 | 10.0B/10.0B\n'));
          proc.emit('close', exitCode, null);
        });
      });
      return proc;
    });
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    dataDir = await mkdtemp(join(tmpdir(), 'gcp-sync-'));
    const childProcess = await import('node:child_process');
    mockSpawn = vi.fn<(...args: unknown[]) => unknown>();
    childProcess.spawn = mockSpawn as typeof childProcess.spawn;
  });

  afterEach(async () => {
    vi.clearAllMocks();
    await rm(dataDir, { recursive: true, force: true });
  });

  const rawPeriodDir = (period: string): string => join(dataDir, String(providerName), 'raw', `daily-${period}`);
  const etagPath = (): string => join(dataDir, String(providerName), 'meta', 'sync-etags.json');

  it('downloads, canonicalizes and installs a period, then records its etags', async () => {
    nextProcess(dest => writeBqShard(dest, 3));

    const files = [file('focus/billing_period=2026-01/shard-000000000000.parquet', 'crc-1')];
    const result = await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily', files,
    });

    expect(result.filesDownloaded).toBe(1);
    expect(result.rowsProcessed).toBe(3);

    // The installed period is the canonicalized single file, not the shards.
    expect(await readdir(rawPeriodDir('2026-01'))).toEqual(['part-0.parquet']);

    const etags: unknown = JSON.parse(await readFile(etagPath(), 'utf-8'));
    expect(etags).toEqual({
      '2026-01': { 'focus/billing_period=2026-01/shard-000000000000.parquet': 'crc-1' },
    });
  });

  it('installs the hourly tier into raw/hourly-* with its own etag file', async () => {
    // The GCP FOCUS export is delivered at hourly grain and the exporter
    // publishes both grains from it, so a GCP provider can carry a real
    // hourly tier. Hardcoding 'daily' here would land intraday rows in
    // raw/daily-*, where the daily views would then double-count them
    // alongside the rolled-up daily tier reading the same months.
    nextProcess(dest => writeBqShard(dest, 2));

    const result = await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus/hourly', providerName, dataDir, expectedDataType: 'hourly',
      files: [file('focus/hourly/billing_period=2026-01/shard-000000000000.parquet', 'crc-h')],
    });

    expect(result.rowsProcessed).toBe(2);
    expect(await readdir(join(dataDir, String(providerName), 'raw', 'hourly-2026-01'))).toEqual(['part-0.parquet']);
    // The daily tier's directory and etag file are untouched — the two tiers
    // track their periods independently.
    await expect(readdir(rawPeriodDir('2026-01'))).rejects.toThrow();
    const etags: unknown = JSON.parse(
      await readFile(join(dataDir, String(providerName), 'meta', 'sync-etags-hourly.json'), 'utf-8'),
    );
    expect(etags).toEqual({
      '2026-01': { 'focus/hourly/billing_period=2026-01/shard-000000000000.parquet': 'crc-h' },
    });
  });

  it('passes the period prefix as the rsync source and stages outside raw/', async () => {
    let observedArgv: string[] = [];
    mockSpawn.mockImplementationOnce((_bin: unknown, args: unknown) => {
      const proc = new MockChildProcess();
      observedArgv = Array.isArray(args) ? args.map(String) : [];
      const dest = observedArgv[3] ?? '';
      queueMicrotask(() => { void writeBqShard(dest, 1).then(() => { proc.emit('close', 0, null); }); });
      return proc;
    });

    await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-03/shard-000000000000.parquet')],
    });

    expect(observedArgv[0]).toBe('storage');
    expect(observedArgv[1]).toBe('rsync');
    expect(observedArgv[2]).toBe('gs://focus-export/focus/billing_period=2026-03/');
    // Staging under raw/ would be picked up by the query layer's
    // raw/{tier}-*/*.parquet glob mid-sync, mixing export shards into a read.
    expect(observedArgv[3]).not.toContain(join('raw', 'daily-'));
    // Staging is keyed by tier so a concurrent daily+hourly sync of the same
    // month cannot clobber each other's shards.
    expect(observedArgv[3]).toContain(join('meta', 'staging-gcp', 'daily', '2026-03'));
    // Mirrors deletions so a re-export with fewer shards leaves no orphans.
    expect(observedArgv).toContain('--delete-unmatched-destination-objects');
  });

  it('only records etags for files under the synced prefix, not the whole period group', async () => {
    // `extractPeriod` matches `billing_period=YYYY-MM` anywhere in a key, so a
    // provider pointed one level too high (`gs://bkt/focus` instead of
    // `gs://bkt/focus/daily`) groups the daily AND hourly trees under one
    // period. rsync mirrors only the FIRST file's prefix — but etags used to
    // be written for every file in the group, so the un-downloaded half was
    // marked synced. The next inventory read it as up to date forever.
    nextProcess(dest => writeBqShard(dest, 5));

    const result = await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [
        file('focus/daily/billing_period=2026-01/shard-000000000000.parquet', 'crc-daily'),
        file('focus/hourly/billing_period=2026-01/shard-000000000000.parquet', 'crc-hourly'),
      ],
    });

    // Only the one file under the synced prefix counts.
    expect(result.filesDownloaded).toBe(1);

    const etags: unknown = JSON.parse(await readFile(etagPath(), 'utf-8'));
    expect(etags).toEqual({
      '2026-01': { 'focus/daily/billing_period=2026-01/shard-000000000000.parquet': 'crc-daily' },
    });
  });

  it('runs gcloud as the impersonated service account when one is configured', async () => {
    // ADC impersonation covers the listing SDK but NOT the CLI, which uses
    // gcloud's own signed-in identity. Without this flag the two halves of a
    // sync authenticate as different principals and the least-privilege
    // service account is bypassed for the half that moves the data.
    let argv: string[] = [];
    mockSpawn.mockImplementationOnce((_bin: unknown, args: unknown) => {
      const proc = new MockChildProcess();
      argv = Array.isArray(args) ? args.map(String) : [];
      const dest = argv.find(a => a.includes('staging-gcp')) ?? '';
      queueMicrotask(() => { void writeBqShard(dest, 1).then(() => { proc.emit('close', 0, null); }); });
      return proc;
    });

    await syncGcpSelectedFiles({
      bucketPath: 'gs://bkt/focus', providerName, dataDir, expectedDataType: 'daily',
      impersonateServiceAccount: 'costgoblin-reader@p.iam.gserviceaccount.com',
      files: [file('focus/billing_period=2026-01/s.parquet')],
    });

    expect(argv).toContain('--impersonate-service-account=costgoblin-reader@p.iam.gserviceaccount.com');
  });

  it('omits the impersonation flag entirely when none is configured', async () => {
    let argv: string[] = [];
    mockSpawn.mockImplementationOnce((_bin: unknown, args: unknown) => {
      const proc = new MockChildProcess();
      argv = Array.isArray(args) ? args.map(String) : [];
      const dest = argv[3] ?? '';
      queueMicrotask(() => { void writeBqShard(dest, 1).then(() => { proc.emit('close', 0, null); }); });
      return proc;
    });
    await syncGcpSelectedFiles({
      bucketPath: 'gs://bkt/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet')],
    });
    expect(argv.some(a => a.startsWith('--impersonate-service-account'))).toBe(false);
  });

  it('caps gcloud s parallelism, unless the user set it themselves', async () => {
    // gcloud defaults to a process per core x 4 threads, each minting its own
    // impersonated token; bursts that size are refused by inspecting networks.
    const envs: Record<string, unknown>[] = [];
    const capture = (): void => {
      mockSpawn.mockImplementationOnce((_bin: unknown, args: unknown, opts: unknown) => {
        const proc = new MockChildProcess();
        const env: unknown = typeof opts === 'object' && opts !== null ? Reflect.get(opts, 'env') : undefined;
        envs.push(typeof env === 'object' && env !== null ? { ...env } : {});
        const argv = Array.isArray(args) ? args.map(String) : [];
        queueMicrotask(() => { void writeBqShard(argv[3] ?? '', 1).then(() => { proc.emit('close', 0, null); }); });
        return proc;
      });
    };
    const run = (): Promise<unknown> => syncGcpSelectedFiles({
      bucketPath: 'gs://bkt/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet')],
    });

    capture();
    await run();
    expect(envs[0]?.['CLOUDSDK_STORAGE_PROCESS_COUNT']).toBe('4');
    expect(envs[0]?.['CLOUDSDK_STORAGE_THREAD_COUNT']).toBe('4');

    vi.stubEnv('CLOUDSDK_STORAGE_PROCESS_COUNT', '12');
    // Blank is no setting: gcloud would read '' as the value.
    vi.stubEnv('CLOUDSDK_STORAGE_THREAD_COUNT', '');
    try {
      capture();
      await run();
    } finally {
      vi.unstubAllEnvs();
    }
    expect(envs[1]?.['CLOUDSDK_STORAGE_PROCESS_COUNT']).toBe('12');
    expect(envs[1]?.['CLOUDSDK_STORAGE_THREAD_COUNT']).toBe('4');
  });

  it('runs one gcloud rsync at a time across concurrent syncs, and moves on after a failure', async () => {
    // Daily and hourly used to download together, doubling the burst.
    const procs: MockChildProcess[] = [];
    const dests: string[] = [];
    mockSpawn.mockImplementation((_bin: unknown, args: unknown) => {
      const proc = new MockChildProcess();
      const argv = Array.isArray(args) ? args.map(String) : [];
      dests.push(argv[3] ?? '');
      procs.push(proc);
      return proc;
    });
    const settle = async (index: number, code: number): Promise<void> => {
      if (code === 0) await writeBqShard(dests[index] ?? '', 1);
      procs[index]?.emit('close', code, null);
    };

    const daily = syncGcpSelectedFiles({
      bucketPath: 'gs://bkt/focus/daily', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/daily/billing_period=2026-01/s.parquet')],
    });
    const hourly = syncGcpSelectedFiles({
      bucketPath: 'gs://bkt/focus/hourly', providerName, dataDir, expectedDataType: 'hourly',
      files: [file('focus/hourly/billing_period=2026-01/s.parquet')],
    });
    // Which tier reaches the queue first is a race of their staging steps,
    // so outcomes are counted, not assigned. Attached now so neither promise
    // is unhandled while the other is awaited.
    const outcomes = Promise.all([daily, hourly].map(p => p.then(r => r.filesDownloaded, () => -1)));

    try {
      await vi.waitFor(() => { expect(procs).toHaveLength(1); }, { timeout: 10_000 });
      // The second waits for the first, however long it runs.
      await new Promise(resolve => { setTimeout(resolve, 50); });
      expect(procs).toHaveLength(1);

      // A failed download still releases the queue.
      await settle(0, 1);
      await vi.waitFor(() => { expect(procs).toHaveLength(2); }, { timeout: 10_000 });
      await settle(1, 0);
      expect([...await outcomes].sort((x, y) => x - y)).toEqual([-1, 1]);
    } finally {
      // The queue is module state: a process left open here would block every
      // later case in the file.
      for (const proc of procs) proc.emit('close', 1, null);
    }
  }, 30_000);

  it('says a queued sync is waiting, and cancels it at once rather than when the one ahead ends', async () => {
    const procs: MockChildProcess[] = [];
    const dests: string[] = [];
    mockSpawn.mockImplementation((_bin: unknown, args: unknown) => {
      const proc = new MockChildProcess();
      const argv = Array.isArray(args) ? args.map(String) : [];
      dests.push(argv[3] ?? '');
      procs.push(proc);
      return proc;
    });

    const first = syncGcpSelectedFiles({
      bucketPath: 'gs://bkt/focus/daily', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/daily/billing_period=2026-01/s.parquet')],
    });
    try {
      await vi.waitFor(() => { expect(procs).toHaveLength(1); }, { timeout: 10_000 });

      const messages: string[] = [];
      const controller = new AbortController();
      const queued = syncGcpSelectedFiles({
        bucketPath: 'gs://bkt/focus/hourly', providerName, dataDir, expectedDataType: 'hourly',
        files: [file('focus/hourly/billing_period=2026-01/s.parquet')],
        signal: controller.signal,
        onProgress: (p) => { if (p.message !== undefined) messages.push(p.message); },
      });
      const queuedOutcome = queued.then(() => 'resolved', (err: unknown) => (err instanceof Error ? err.message : String(err)));
      await vi.waitFor(() => { expect(messages).toContain('Waiting for another Cloud Storage download to finish…'); }, { timeout: 10_000 });

      controller.abort();
      expect(await queuedOutcome).toBe('Download cancelled');
      // Cancelled before its turn: never spawned, and the first still runs.
      expect(procs).toHaveLength(1);
      expect(procs[0]?.killed).toBe(false);

      await writeBqShard(dests[0] ?? '', 1);
      procs[0]?.emit('close', 0, null);
      await expect(first).resolves.toMatchObject({ filesDownloaded: 1 });
    } finally {
      for (const proc of procs) proc.emit('close', 1, null);
    }
  }, 30_000);

  it('removes the staging directory once the period is installed', async () => {
    nextProcess(dest => writeBqShard(dest, 1));
    await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet')],
    });
    // The tier subdir survives (cheap, empty), but it holds no leftover period
    // staging dirs — that is what would double the on-disk footprint.
    const stagingTierRoot = join(dataDir, String(providerName), 'meta', 'staging-gcp', 'daily');
    await expect(readdir(stagingTierRoot)).resolves.toEqual([]);
  });

  it('fails loudly when no period is under a billing_period folder, instead of mirroring the bucket', async () => {
    // `extractPeriod` matches `billing_period=2026-01` anywhere in the key, but
    // `extractPeriodPrefix` needs a trailing slash and returns '' without one.
    // The source would then collapse to `gs://focus-export/` and rsync would
    // pull the WHOLE bucket into this one period's staging dir.
    //
    // Skipping is right; returning NORMALLY was not. The caller stamps the
    // tier `completed` with a fresh `lastSync` on a resolved promise, so the
    // UI read "synced just now" while the inventory still said `missing` and
    // auto-sync repeated the identical no-op every interval, forever.
    await expect(syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01_shard0.parquet', 'crc-1')],
    })).rejects.toThrow(/No GCP period could be synced/);

    expect(mockSpawn).not.toHaveBeenCalled();
    await expect(readdir(rawPeriodDir('2026-01'))).rejects.toThrow();
  });

  it('rejects a period folder that only ENDS in billing_period=YYYY-MM', async () => {
    // `old_billing_period=2026-01/` has the trailing slash, so an unanchored
    // match accepted it and rsync'd a folder that is not the export's partition.
    await expect(syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/old_billing_period=2026-01/s.parquet', 'crc-1')],
    })).rejects.toThrow(/No GCP period could be synced/);

    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it('syncs the good periods and only warns when SOME have an odd layout', async () => {
    // A partial mismatch must not fail the whole request — the periods that
    // are laid out correctly still install.
    nextProcess(dest => writeBqShard(dest, 4));

    const result = await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [
        file('focus/billing_period=2026-01_shard0.parquet', 'crc-bad'),
        file('focus/billing_period=2026-02/shard-000000000000.parquet', 'crc-good'),
      ],
    });

    expect(result.rowsProcessed).toBe(4);
    expect(await readdir(rawPeriodDir('2026-02'))).toEqual(['part-0.parquet']);
    await expect(readdir(rawPeriodDir('2026-01'))).rejects.toThrow();
  });

  it('keeps gcloud progress lines out of the failure message', async () => {
    // gcloud writes progress to stderr, so the raw buffer carries byte counts.
    // A `503.1MiB` aggregate previously reached `isGcloudDownloadFailure`,
    // whose `503` marker then reported a permission error as an expired session.
    mockSpawn.mockImplementationOnce(() => {
      const proc = new MockChildProcess();
      queueMicrotask(() => {
        proc.stderr.emit('data', Buffer.from(
          'Copying gs://focus-export/focus/billing_period=2026-01/s.parquet to file:///tmp/s.parquet\n'
          + '....\n'
          + 'Completed files 12/50 | 503.1MiB/1.2GiB\n'
          + 'Average throughput: 40.0MiB/s\n'
          + "ERROR: (gcloud.storage.rsync) User does not have storage.objects.get access.\n",
        ));
        proc.emit('close', 1, null);
      });
      return proc;
    });

    const failure = await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet')],
    }).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));

    expect(failure).toContain('storage.objects.get');
    expect(failure).not.toContain('503');
    expect(failure).not.toContain('Copying gs://');
    expect(failure).not.toContain('Average throughput');
  });

  it('rejects without spawning when no trusted gcloud install exists', async () => {
    // A miss must disable the feature, not degrade to a bare-name spawn that
    // PATH order — and therefore a writable early PATH entry — would resolve.
    mockFindGcloudCli.mockReturnValueOnce(null);

    await expect(syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet')],
    })).rejects.toThrow('Google Cloud CLI not found');
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it('rejects an invalid bucket name before any staging or spawn', async () => {
    // Defence in depth behind config load: on Windows the rsync source lands
    // on a cmd.exe line, so a name carrying `"&calc&"` must never get there.
    // Every period shares the bucket, so this throws rather than skipping.
    await expect(syncGcpSelectedFiles({
      bucketPath: String.raw`gs://evil-bkt\o#"&calc&"/focus/daily`, providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/daily/billing_period=2026-01/shard-000000000000.parquet')],
    })).rejects.toThrow(/Invalid GCS bucket name/);
    expect(mockSpawn).not.toHaveBeenCalled();
    await expect(readdir(join(dataDir, String(providerName), 'meta', 'staging-gcp'))).rejects.toThrow();
    await expect(readdir(join(dataDir, String(providerName)))).rejects.toThrow();
  });

  it('leaves an already-installed period untouched when the download fails', async () => {
    // Install 2026-01 first, then fail a re-sync of it.
    nextProcess(dest => writeBqShard(dest, 2));
    await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet', 'crc-1')],
    });
    const before = await readFile(join(rawPeriodDir('2026-01'), 'part-0.parquet'));

    mockSpawn.mockImplementationOnce(() => {
      const proc = new MockChildProcess();
      queueMicrotask(() => {
        proc.stderr.emit('data', Buffer.from('Max retries exceeded\n'));
        proc.emit('close', 1, null);
      });
      return proc;
    });

    await expect(syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet', 'crc-2')],
    })).rejects.toThrow(/gcloud storage rsync failed/);

    // Byte-identical: a failed sync must never leave a period half-replaced.
    expect(await readFile(join(rawPeriodDir('2026-01'), 'part-0.parquet'))).toEqual(before);
    // And the old etag stands, so the period still reads as stale and retries.
    const etags: unknown = JSON.parse(await readFile(etagPath(), 'utf-8'));
    expect(etags).toEqual({ '2026-01': { 'focus/billing_period=2026-01/s.parquet': 'crc-1' } });
  });

  it('does not install a period, or its etags, when canonicalization fails', async () => {
    // Shards that are not a FOCUS export at all.
    nextProcess(async (dest) => {
      await mkdir(dest, { recursive: true });
      await writeFile(join(dest, 'shard-000000000000.parquet'), 'not parquet');
    });

    await expect(syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet')],
    })).rejects.toThrow();

    await expect(readdir(rawPeriodDir('2026-01'))).rejects.toThrow();
    await expect(readFile(etagPath(), 'utf-8')).rejects.toThrow();
  });

  it('stops at the first failing period, keeping earlier periods and their etags', async () => {
    nextProcess(dest => writeBqShard(dest, 1));
    mockSpawn.mockImplementationOnce(() => {
      const proc = new MockChildProcess();
      queueMicrotask(() => { proc.emit('close', 1, null); });
      return proc;
    });

    await expect(syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [
        file('focus/billing_period=2026-01/s.parquet', 'crc-jan'),
        file('focus/billing_period=2026-02/s.parquet', 'crc-feb'),
      ],
    })).rejects.toThrow();

    expect(await readdir(rawPeriodDir('2026-01'))).toEqual(['part-0.parquet']);
    await expect(readdir(rawPeriodDir('2026-02'))).rejects.toThrow();
    const etags: unknown = JSON.parse(await readFile(etagPath(), 'utf-8'));
    expect(etags).toEqual({ '2026-01': { 'focus/billing_period=2026-01/s.parquet': 'crc-jan' } });
  });

  it('does nothing when aborted before it starts', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet')],
      signal: controller.signal,
    });
    expect(result).toEqual({ filesDownloaded: 0, rowsProcessed: 0 });
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it('rejects with the cancellation message when aborted mid-download', async () => {
    const controller = new AbortController();
    mockSpawn.mockImplementationOnce(() => {
      const proc = new MockChildProcess();
      queueMicrotask(() => { controller.abort(); });
      return proc;
    });

    await expect(syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet')],
      signal: controller.signal,
    })).rejects.toThrow('Download cancelled');
    // The handlers string-match this exact message to render "cancelled"
    // rather than a failure, and `raw/` must be untouched either way.
    await expect(readdir(rawPeriodDir('2026-01'))).rejects.toThrow();
  });

  it('advances progress from the CLI\'s "Copying" lines, which is all it emits', async () => {
    // Verified against gcloud 578 on a real bucket: rsync announces each
    // transfer as it starts and then draws a progress bar — there is no
    // running byte count to scrape. Without deriving progress from those
    // announcements the bar sits at zero for the whole period.
    const progress: SyncProgress[] = [];
    const key = (n: string): string => `focus/billing_period=2026-01/shard-${n}.parquet`;
    mockSpawn.mockImplementationOnce((_bin: unknown, args: unknown) => {
      const proc = new MockChildProcess();
      const dest = (Array.isArray(args) ? args.map(String) : [])[3] ?? '';
      queueMicrotask(() => {
        void writeBqShard(dest, 1).then(() => {
          proc.stderr.emit('data', Buffer.from(
            `At gs://bkt/focus/billing_period=2026-01/**, worker process 1 thread 2 listed 2...\n`
            + `Copying gs://bkt/${key('000000000000')} to file:///tmp/a.parquet\n`
            + `Copying gs://bkt/${key('000000000001')} to file:///tmp/b.parquet\n`
            + `.......\nAverage throughput: 1.0MiB/s\n`));
          proc.emit('close', 0, null);
        });
      });
      return proc;
    });

    await syncGcpSelectedFiles({
      bucketPath: 'gs://bkt/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file(key('000000000000'), 'h1', 1000), file(key('000000000001'), 'h2', 3000)],
      onProgress: (p) => { progress.push(p); },
    });

    const downloading = progress.filter(p => p.phase === 'downloading');
    // The second "Copying" implies the first file landed: 1 of 2, 1000 bytes.
    expect(downloading.some(p => p.filesDone === 1 && p.bytesDone === 1000)).toBe(true);
    // Never runs backwards, and never past the total.
    const bytes = downloading.map(p => p.bytesDone ?? 0);
    expect(bytes).toEqual([...bytes].sort((a, b) => a - b));
    expect(Math.max(...bytes)).toBeLessThanOrEqual(4000);
    const last = progress.at(-1);
    expect(last?.phase).toBe('done');
    expect(last?.bytesDone).toBe(4000);
  });

  it('counts the repartitioning phase in periods, not files', async () => {
    // filesDone was the running FILE count against a periods total, so two
    // shards in one period reported "2 of 1" and the UI fraction ran to 200%.
    const progress: SyncProgress[] = [];
    nextProcess(dest => writeBqShard(dest, 1));
    await syncGcpSelectedFiles({
      bucketPath: 'gs://bkt/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [
        file('focus/billing_period=2026-01/a.parquet', 'h1'),
        file('focus/billing_period=2026-01/b.parquet', 'h2'),
      ],
      onProgress: (p) => { progress.push(p); },
    });
    for (const p of progress.filter(p => p.phase === 'repartitioning')) {
      expect(p.filesDone).toBeLessThanOrEqual(p.filesTotal);
    }
  });

  it('reports an exact byte total from the listing, before any CLI output', async () => {
    const progress: SyncProgress[] = [];
    nextProcess(dest => writeBqShard(dest, 1));

    await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/billing_period=2026-01/s.parquet', 'h', 4096)],
      onProgress: (p) => { progress.push(p); },
    });

    // Unlike the AWS path, which has to scrape a total out of CLI stdout.
    expect(progress.every(p => p.bytesTotal === 4096 || p.bytesTotal === undefined)).toBe(true);
    expect(progress.some(p => p.phase === 'repartitioning')).toBe(true);
    const last = progress.at(-1);
    expect(last?.phase).toBe('done');
    expect(last?.bytesDone).toBe(4096);
  });

  it('never rsyncs a key that is not under the configured bucket path', async () => {
    // The file list reaches this arm from the renderer (data:sync-periods)
    // unvalidated, and a period's first key picks the rsync source. As on the
    // AWS arm, a key outside the provider's bucket path is dropped.
    nextProcess(dest => writeBqShard(dest, 2));

    const result = await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus/daily', providerName, dataDir, expectedDataType: 'daily',
      files: [
        file('other-team/export/billing_period=2026-01/shard-000000000000.parquet', 'crc-outside'),
        file('focus/daily/billing_period=2026-01/shard-000000000000.parquet', 'crc-inside'),
      ],
    });

    expect(mockSpawn).toHaveBeenCalledTimes(1);
    const argv: unknown = mockSpawn.mock.calls[0]?.[1];
    expect(Array.isArray(argv) ? String(argv[2]) : '').toBe('gs://focus-export/focus/daily/billing_period=2026-01/');
    expect(result.filesDownloaded).toBe(1);
    const etags: unknown = JSON.parse(await readFile(etagPath(), 'utf-8'));
    expect(etags).toEqual({
      '2026-01': { 'focus/daily/billing_period=2026-01/shard-000000000000.parquet': 'crc-inside' },
    });
  });

  it('fails loudly, instead of reporting a sync of nothing, when no requested key is under the bucket path', async () => {
    await expect(syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus/daily', providerName, dataDir, expectedDataType: 'daily',
      files: [file('other-team/export/billing_period=2026-01/shard-000000000000.parquet', 'crc-outside')],
    })).rejects.toThrow(/None of the 1 requested GCP file\(s\) is under gs:\/\/focus-export\/focus\/daily/);
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it('takes the period from the partition folder, not an ancestor folder that contains the token', async () => {
    // An unanchored match read `old_billing_period=2025-12` off the ancestor
    // and filed every month under 2025-12, while the inventory (parsePartition)
    // listed 2026-01 and 2026-02 — so they read "missing" forever.
    nextProcess(dest => writeBqShard(dest, 1));
    nextProcess(dest => writeBqShard(dest, 1));

    await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/old_billing_period=2025-12/daily', providerName, dataDir, expectedDataType: 'daily',
      files: [
        file('old_billing_period=2025-12/daily/billing_period=2026-01/shard-000000000000.parquet', 'crc-jan'),
        file('old_billing_period=2025-12/daily/billing_period=2026-02/shard-000000000000.parquet', 'crc-feb'),
      ],
    });

    expect(await readdir(rawPeriodDir('2026-01'))).toEqual(['part-0.parquet']);
    expect(await readdir(rawPeriodDir('2026-02'))).toEqual(['part-0.parquet']);
    await expect(readdir(rawPeriodDir('2025-12'))).rejects.toThrow();
    const etags: unknown = JSON.parse(await readFile(etagPath(), 'utf-8'));
    expect(Object.keys(etags !== null && typeof etags === 'object' ? etags : {}).sort()).toEqual(['2026-01', '2026-02']);
  });

  it('files a key with no partition folder of its own under the folder it is synced from, not the ancestor token', async () => {
    // The rsync source is the key's LAST billing_period= folder, so the
    // period must be that folder's too, or 2026-03 is installed as 2025-12.
    nextProcess(dest => writeBqShard(dest, 1));

    await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/old_billing_period=2025-12/daily', providerName, dataDir, expectedDataType: 'daily',
      files: [file('old_billing_period=2025-12/daily/billing_period=2026-03/part/shard-000000000000.parquet', 'crc-mar')],
    });

    const argv: unknown = mockSpawn.mock.calls[0]?.[1];
    expect(Array.isArray(argv) ? String(argv[2]) : '').toBe('gs://focus-export/old_billing_period=2025-12/daily/billing_period=2026-03/');
    expect(await readdir(rawPeriodDir('2026-03'))).toEqual(['part-0.parquet']);
    await expect(readdir(rawPeriodDir('2025-12'))).rejects.toThrow();
  });

  it.each([
    ['!', 'team!x'],
    ['NUL', 'team\u0000x'],
  ])('skips a period whose prefix holds %s (cmd.exe cannot quote it) instead of failing the whole sync', async (_label, folder) => {
    await expect(syncGcpSelectedFiles({
      bucketPath: `gs://focus-export/${folder}/daily`, providerName, dataDir, expectedDataType: 'daily',
      files: [file(`${folder}/daily/billing_period=2026-01/shard-000000000000.parquet`, 'crc-1')],
    })).rejects.toThrow(/No GCP period could be synced/);
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it('skips keys with no recognizable billing period rather than syncing them somewhere odd', async () => {
    const result = await syncGcpSelectedFiles({
      bucketPath: 'gs://focus-export/focus', providerName, dataDir, expectedDataType: 'daily',
      files: [file('focus/BILLING_PERIOD=2026-01/s.parquet'), file('focus/loose.parquet')],
    });
    expect(result.filesDownloaded).toBe(0);
    expect(mockSpawn).not.toHaveBeenCalled();
  });
});

describe('parseGcloudCopyingKey', () => {
  it('extracts the object key from a real gcloud rsync announcement', () => {
    expect(parseGcloudCopyingKey('Copying gs://my-bucket/focus/billing_period=2026-01/shard-000000000000.parquet to file:///tmp/x.parquet'))
      .toBe('focus/billing_period=2026-01/shard-000000000000.parquet');
  });

  it('ignores the other lines gcloud emits', () => {
    expect(parseGcloudCopyingKey('At gs://bkt/focus/**, worker process 1 thread 2 listed 2...')).toBeNull();
    expect(parseGcloudCopyingKey('.......')).toBeNull();
    expect(parseGcloudCopyingKey('Average throughput: 1.0MiB/s')).toBeNull();
    expect(parseGcloudCopyingKey('')).toBeNull();
  });
});

describe('parseGcloudCompletedBytes', () => {
  it('reads the byte pair out of a gcloud progress line', () => {
    expect(parseGcloudCompletedBytes('Completed files 3/10 | 12.0MiB/40.0MiB'))
      .toEqual({ bytesDone: 12 * 1024 * 1024, bytesTotal: 40 * 1024 * 1024 });
    // gcloud spells the kibibyte unit differently from the AWS CLI.
    expect(parseGcloudCompletedBytes('Completed files 1/1 | 512.0kiB/1.0MiB'))
      .toEqual({ bytesDone: 512 * 1024, bytesTotal: 1024 * 1024 });
  });

  it('returns null for lines without a byte pair, so the last numbers stand', () => {
    expect(parseGcloudCompletedBytes('Copying gs://bucket/obj to file://tmp/obj')).toBeNull();
    expect(parseGcloudCompletedBytes('Completed files 3/10')).toBeNull();
    expect(parseGcloudCompletedBytes('')).toBeNull();
    // A zero total would make the progress fraction a division by zero.
    expect(parseGcloudCompletedBytes('Completed files 0/0 | 0.0B/0.0B')).toBeNull();
  });

  it('rejects a long unit-less digit run without pathological backtracking', () => {
    expect(parseGcloudCompletedBytes(`Completed files 3/10 | ${'9'.repeat(10_000)}`)).toBeNull();
    expect(parseGcloudCompletedBytes(`${'1.'.repeat(5_000)}MiB`)).toBeNull();
  });

  it('still matches a byte pair whose first number starts mid-line after other digits', () => {
    expect(parseGcloudCompletedBytes('files 37 done, 12.0MiB/40.0MiB'))
      .toEqual({ bytesDone: 12 * 1024 * 1024, bytesTotal: 40 * 1024 * 1024 });
  });
});
