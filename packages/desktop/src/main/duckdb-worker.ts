import { parentPort, workerData } from 'node:worker_threads';
// Imported from the browser-safe entry so esbuild bundles only these (pure)
// modules' graph into the worker — never the node-only sync/aws code that
// the full `@costgoblin/core` barrel would pull in (it isn't externalized here).
import { QUERY_CANCELLED_MESSAGE, buildDuckDbSandboxStatements, isDuckDbSandboxOptions } from '@costgoblin/core/browser';
import type { DuckDBConnection, DuckDBInstance, DuckDBPreparedStatement } from './duckdb-loader.js';
import { createResourcePool } from './connection-pool.js';
import type { ResourcePool } from './connection-pool.js';
import { DUCKDB_SETTINGS_ENV, computeDefaultThreads, computeQueryPoolSize, resolveMemoryGB } from './duckdb-tuning.js';
import type { DuckDBSettings } from './duckdb-tuning.js';

interface DuckDBModule {
  DuckDBInstance: { create: () => Promise<DuckDBInstance> };
  StatementType: { readonly SELECT: number; readonly MULTI: number };
}

/** The `statementType` codes the sandboxed mode reads: what a prepared SELECT
 *  (WITH … SELECT included) reports, and what DuckDB 2.0 reports for one
 *  string it expands into several statements (a PIVOT that does not list its
 *  values). Set when the module loads. */
let selectStatementType: number | null = null;
let multiStatementType: number | null = null;

async function createDuckDB(): Promise<DuckDBInstance> {
  const duckdb = (await import('@duckdb/node-api')) as unknown as DuckDBModule;
  selectStatementType = duckdb.StatementType.SELECT;
  multiStatementType = duckdb.StatementType.MULTI;
  return duckdb.DuckDBInstance.create();
}

/** The settings whoever spawned this process passed in its environment: for
 *  a process that replaces a dead one, everything `configure` was told so
 *  far. They are applied before 'ready', which a 'configure' message cannot
 *  promise: the queries held for the new process are sent right behind it,
 *  and one that spilled before `temp_directory` was set would pin DuckDB's
 *  default directory for good. Nothing is passed to a worker thread. */
function spawnSettings(): DuckDBSettings {
  const raw = process.env[DUCKDB_SETTINGS_ENV];
  if (raw === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isSettings(parsed)) return {};
    return { tempDir: parsed.tempDir, memoryGB: parsed.memoryGB, threads: parsed.threads };
  } catch {
    return {};
  }
}

async function configureDuckDB(conn: DuckDBConnection, settings: DuckDBSettings): Promise<void> {
  // memory_limit and threads are instance-global in DuckDB, so applying them on
  // any connection affects the whole instance. Callers pass the resolved
  // effective values (user override or computed default); absent fields fall
  // back to the computed defaults so a partial message never under-provisions.
  // The memory value is held to the ceiling again here, where the limit is
  // set: one above it ends the app (see MAX_MEMORY_GB), whoever sent it.
  const memGB = resolveMemoryGB(settings.memoryGB);
  const threads = settings.threads ?? computeDefaultThreads();
  await conn.run(`SET memory_limit = '${String(memGB)}GB'`);
  await conn.run(`SET threads = ${String(threads)}`);
  if (settings.tempDir !== undefined) {
    await conn.run(`SET temp_directory = '${settings.tempDir.replaceAll("'", "''")}'`);
  }
}

// ---------------------------------------------------------------------------
// Who started this bundle
// ---------------------------------------------------------------------------

function hasProps(msg: unknown): msg is Record<string, unknown> {
  return typeof msg === 'object' && msg !== null;
}

function isSettings(value: unknown): value is Record<string, unknown> & DuckDBSettings {
  if (!hasProps(value)) return false;
  if (value['tempDir'] !== undefined && typeof value['tempDir'] !== 'string') return false;
  if (value['memoryGB'] !== undefined && typeof value['memoryGB'] !== 'number') return false;
  if (value['threads'] !== undefined && typeof value['threads'] !== 'number') return false;
  return true;
}

/** The channel to whoever started this bundle. */
interface ParentLink {
  /** Whether memory can be shared over it: with the thread that owns a worker
   *  thread only. A process's channel cannot carry a SharedArrayBuffer (a
   *  utility process's refuses the whole message: "An object could not be
   *  cloned"), and another process could not wait on one anyway. */
  readonly sharesMemory: boolean;
  post(message: WorkerResponse): void;
  onMessage(listener: (message: unknown) => void): void;
}

/** `process.parentPort` as an Electron utility process has it. */
interface UtilityParentPort {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (event: { readonly data: unknown }) => void): unknown;
}

function isUtilityParentPort(value: unknown): value is UtilityParentPort {
  return hasProps(value) && typeof value['postMessage'] === 'function' && typeof value['on'] === 'function';
}

/** The same bundle runs under three hosts, told apart by the channel each
 *  one gives it:
 *  - a worker thread of the main process: the MCP server's sandboxed instance;
 *  - an Electron utility process: the app's shared instance, in a process of
 *    its own so that a native failure in DuckDB ends this process and not the
 *    app (`duckdb-supervisor.ts` starts the next one);
 *  - a child process forked by Node: how the integration tests run that same
 *    shared instance without Electron. */
function connectToParent(): ParentLink {
  if (parentPort !== null) {
    const port = parentPort;
    return {
      sharesMemory: true,
      post: (message) => { port.postMessage(message); },
      onMessage: (listener) => { port.on('message', listener); },
    };
  }
  const utilityPort: unknown = Reflect.get(process, 'parentPort');
  if (isUtilityParentPort(utilityPort)) {
    return {
      sharesMemory: false,
      post: (message) => { utilityPort.postMessage(message); },
      onMessage: (listener) => { utilityPort.on('message', (event) => { listener(event.data); }); },
    };
  }
  if (typeof process.send === 'function') {
    const send = process.send.bind(process);
    // The parent is gone: nobody is left to answer. Killed, not exited: an
    // exit that tears Node down while a query runs aborts in DuckDB's
    // binding ("uncaught exception of type Napi::Error"), and this must not
    // leave a crash report for a process nobody was using.
    process.on('disconnect', () => { process.kill(process.pid, 'SIGKILL'); });
    return {
      sharesMemory: false,
      post: (message) => { send(message); },
      onMessage: (listener) => { process.on('message', listener); },
    };
  }
  throw new Error('duckdb-worker must be started as a worker thread, an Electron utility process or a forked child process');
}

const parent = connectToParent();

// ---------------------------------------------------------------------------
// Worker mode — decided once from workerData at spawn
// ---------------------------------------------------------------------------

/** `shared`: the app's unrestricted instance (dashboards, Explorer, rollups),
 *  tuned by later 'configure' messages; the only mode outside a worker thread,
 *  where there is no workerData. `sandboxed`: a dedicated instance for
 *  untrusted (MCP) SQL — the ordered sandbox SETs run on the init connection
 *  before 'ready', the configuration is then locked, and 'configure' is
 *  ignored. `invalid`: workerData was present but malformed; init fails. */
type WorkerMode =
  | { readonly kind: 'shared' }
  | { readonly kind: 'sandboxed'; readonly statements: readonly string[] }
  | { readonly kind: 'invalid'; readonly reason: string };

function resolveWorkerMode(data: unknown): WorkerMode {
  if (data === undefined || data === null) return { kind: 'shared' };
  if (!hasProps(data) || !isDuckDbSandboxOptions(data['sandbox'])) {
    return { kind: 'invalid', reason: 'malformed workerData (expected { sandbox: DuckDbSandboxOptions })' };
  }
  try {
    return { kind: 'sandboxed', statements: buildDuckDbSandboxStatements(data['sandbox']) };
  } catch (err: unknown) {
    return { kind: 'invalid', reason: err instanceof Error ? err.message : String(err) };
  }
}

const mode: WorkerMode = resolveWorkerMode(workerData);

type WorkerResponse =
  | { kind: 'ready'; settled?: SharedArrayBuffer }
  | { kind: 'started'; id: number }
  | { kind: 'rows'; id: number; rows: Readonly<Record<string, unknown>>[] }
  | { kind: 'error'; id: number; message: string };

function isQueryRequest(msg: unknown): msg is { kind: 'query'; id: number; sql: string; fresh?: boolean } {
  if (!hasProps(msg)) return false;
  if (msg['fresh'] !== undefined && typeof msg['fresh'] !== 'boolean') return false;
  return msg['kind'] === 'query' && typeof msg['id'] === 'number' && typeof msg['sql'] === 'string';
}

function isPreparedQueryRequest(msg: unknown): msg is { kind: 'prepared-query'; id: number; sql: string; params: unknown[] } {
  if (!hasProps(msg)) return false;
  return msg['kind'] === 'prepared-query' && typeof msg['id'] === 'number' && typeof msg['sql'] === 'string' && Array.isArray(msg['params']);
}

function isCancelRequest(msg: unknown): msg is { kind: 'cancel-pending'; builds?: boolean } {
  if (!hasProps(msg)) return false;
  if (msg['builds'] !== undefined && typeof msg['builds'] !== 'boolean') return false;
  return msg['kind'] === 'cancel-pending';
}

function isDrainRequest(msg: unknown): msg is { kind: 'drain' } {
  return hasProps(msg) && msg['kind'] === 'drain';
}

function isConfigureRequest(msg: unknown): msg is { kind: 'configure'; tempDir?: string; memoryGB?: number; threads?: number } {
  return isSettings(msg) && msg['kind'] === 'configure';
}

// ---------------------------------------------------------------------------
// Query cancellation state
// ---------------------------------------------------------------------------
const cancelledIds = new Set<number>();
const queuedIds = new Set<number>();  // waiting for pool.acquire()
const runningIds = new Set<number>(); // executing in DuckDB
const runningConns = new Map<number, DuckDBConnection>(); // id → connection for interrupt()
const buildIds = new Set<number>();   // `fresh` queries: rollup partition builds

// ---------------------------------------------------------------------------
// Drain — letting the thread be torn down safely
// ---------------------------------------------------------------------------
// A DuckDB call still in flight when this thread is torn down aborts the whole
// process: its completion runs in an environment that can no longer take it,
// throws, and nothing catches the throw. A process that is exiting therefore
// asks for a drain first and waits until every request it posted has settled.
// (terminate() waits for the requests' answers instead, see duckdb-client.ts.)
// Only a worker thread is drained. In a process of its own this bundle is
// killed, which goes through no teardown, and the counter below is not shared.

/** How many requests have settled, for the owner to compare with how many it
 *  posted. Shared memory, because an owner that is exiting waits on it with
 *  its event loop stopped: it can read this, it cannot receive a message. */
const settledBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
const settledCount = new Int32Array(settledBuffer);

function requestSettled(): void {
  Atomics.add(settledCount, 0, 1);
  Atomics.notify(settledCount, 0);
}

/** The message kinds the owner counts as requests. */
const COUNTED_KINDS: ReadonlySet<unknown> = new Set(['query', 'prepared-query', 'configure']);

function isCountedRequest(msg: unknown): boolean {
  return hasProps(msg) && COUNTED_KINDS.has(msg['kind']);
}

/** Cancels everything, builds included: nothing is meant to run after a
 *  drain. The queries in flight are interrupted until each has settled, as for
 *  any cancel (see keepInterruptingCancelled). */
function handleDrain(): void {
  handleCancelPending(true);
}

/** The sandboxed instance runs SQL an MCP client controls, and `conn.run`
 *  executes EVERY statement in its string (duckdb_query): a stacked COPY could
 *  write inside allowed_directories — the workspace's own billing Parquet and
 *  org-account-tags.json — a stacked CREATE MACRO could redefine a built-in for
 *  every later query, and a stacked query hands back its first, un-LIMITed
 *  result. So sandboxed requests are always prepared (DuckDB refuses to prepare
 *  more than one statement) and only a SELECT may run: an allow-list checked by
 *  DuckDB's own parser, not by run_sql's regex guard. */
const SANDBOX_SELECT_ONLY_MESSAGE = 'Only a single SELECT statement can run on this DuckDB instance.';
/** DuckDB expands a PIVOT whose values are not listed into two statements (a
 *  CREATE TYPE for the value enum, then the SELECT): it prepares as one
 *  statement of type MULTI, which gets this message. */
const SANDBOX_MULTI_STATEMENT_MESSAGE =
  `${SANDBOX_SELECT_ONLY_MESSAGE} A PIVOT has to list its values to run as one: PIVOT ... ON col IN ('a', 'b') USING ...`;

function assertSandboxedSelect(stmt: DuckDBPreparedStatement): void {
  if (multiStatementType !== null && stmt.statementType === multiStatementType) {
    throw new Error(SANDBOX_MULTI_STATEMENT_MESSAGE);
  }
  if (selectStatementType === null || stmt.statementType !== selectStatementType) {
    throw new Error(SANDBOX_SELECT_ONLY_MESSAGE);
  }
}

/** Prepare `sql`; on the sandboxed instance, DuckDB's refusal to prepare more
 *  than one statement becomes the sandbox's own message. That refusal only
 *  ever means stacked statements (a PIVOT that does not list its values
 *  prepares, as MULTI), so it gets no PIVOT hint. */
async function prepareStatement(conn: DuckDBConnection, sql: string): Promise<DuckDBPreparedStatement> {
  try {
    return await conn.prepare(sql);
  } catch (err: unknown) {
    if (mode.kind === 'sandboxed' && err instanceof Error && err.message.includes('Cannot prepare multiple statements')) {
      throw new Error(SANDBOX_SELECT_ONLY_MESSAGE);
    }
    throw err;
  }
}

async function fetchAllRows(
  conn: DuckDBConnection,
  sql: string,
  isCancelled: () => boolean,
): Promise<Readonly<Record<string, unknown>>[]> {
  if (mode.kind === 'sandboxed') return fetchAllRowsPrepared(conn, sql, [], isCancelled);
  const result = await conn.run(sql);
  const cols = result.columnCount;
  const names: string[] = [];
  for (let i = 0; i < cols; i++) names.push(result.columnName(i));

  const rows: Record<string, unknown>[] = [];
  let chunk = await result.fetchChunk();
  while (chunk !== null && chunk.rowCount > 0) {
    if (isCancelled()) return [];
    for (let r = 0; r < chunk.rowCount; r++) {
      const row: Record<string, unknown> = {};
      for (let c = 0; c < cols; c++) {
        const name = names[c];
        if (name !== undefined) row[name] = chunk.getColumnVector(c).getItem(r);
      }
      rows.push(row);
    }
    chunk = await result.fetchChunk();
  }
  return rows;
}

function bindParams(stmt: import('./duckdb-loader.js').DuckDBPreparedStatement, params: unknown[]): void {
  for (let i = 0; i < params.length; i++) {
    const val = params[i];
    const idx = i + 1; // DuckDB uses 1-based parameter indices
    if (val === null || val === undefined) {
      stmt.bindNull(idx);
    } else if (typeof val === 'string') {
      stmt.bindVarchar(idx, val);
    } else if (typeof val === 'number') {
      if (Number.isInteger(val)) {
        stmt.bindInteger(idx, val);
      } else {
        stmt.bindDouble(idx, val);
      }
    } else if (typeof val === 'boolean') {
      stmt.bindBoolean(idx, val);
    } else if (typeof val === 'bigint') {
      stmt.bindInteger(idx, Number(val));
    } else {
      stmt.bindVarchar(idx, JSON.stringify(val));
    }
  }
}

async function fetchAllRowsPrepared(
  conn: DuckDBConnection,
  sql: string,
  params: unknown[],
  isCancelled: () => boolean,
): Promise<Readonly<Record<string, unknown>>[]> {
  const stmt = await prepareStatement(conn, sql);
  try {
    if (mode.kind === 'sandboxed') assertSandboxedSelect(stmt);
    bindParams(stmt, params);
    const result = await stmt.run();
    const cols = result.columnCount;
    const names: string[] = [];
    for (let i = 0; i < cols; i++) names.push(result.columnName(i));

    const rows: Record<string, unknown>[] = [];
    let chunk = await result.fetchChunk();
    while (chunk !== null && chunk.rowCount > 0) {
      if (isCancelled()) return [];
      for (let r = 0; r < chunk.rowCount; r++) {
        const row: Record<string, unknown> = {};
        for (let c = 0; c < cols; c++) {
          const name = names[c];
          if (name !== undefined) row[name] = chunk.getColumnVector(c).getItem(r);
        }
        rows.push(row);
      }
      chunk = await result.fetchChunk();
    }
    return rows;
  } finally {
    stmt.destroySync();
  }
}

let poolPromise: Promise<ResourcePool<DuckDBConnection>> | null = null;
let dbInstance: DuckDBInstance | null = null;

/** Sandboxed mode: run the ordered sandbox SETs (lock last) on the init
 *  connection. Any failure propagates — the instance is closed and init fails,
 *  so the caller never gets an unsandboxed instance it believes is sandboxed. */
async function applySandbox(db: DuckDBInstance, initConn: DuckDBConnection, statements: readonly string[]): Promise<void> {
  try {
    for (const stmt of statements) {
      await initConn.run(stmt);
    }
  } catch (err: unknown) {
    initConn.disconnectSync();
    db.closeSync();
    throw err;
  }
}

function getPool(): Promise<ResourcePool<DuckDBConnection>> {
  poolPromise ??= (async () => {
    if (mode.kind === 'invalid') throw new Error(`sandbox setup failed: ${mode.reason}`);
    const db = await createDuckDB();
    const initConn = await db.connect();
    if (mode.kind === 'sandboxed') {
      await applySandbox(db, initConn, mode.statements);
    } else {
      // Before 'ready', so no query ever runs under other settings: a process
      // host hands over the settings at spawn (see spawnSettings). Without
      // any, the computed defaults apply and a 'configure' message sets the
      // rest later.
      await configureDuckDB(initConn, spawnSettings());
    }
    initConn.disconnectSync();
    dbInstance = db;
    return createResourcePool(computeQueryPoolSize(), () => db.connect());
  })();
  return poolPromise;
}

/** The initialized DuckDB instance, for callers that need a connection outside
 *  the pool (a `fresh` query). Awaits getPool() so the instance exists and its
 *  memory/thread limits are applied before the first fresh connect. */
async function getInstance(): Promise<DuckDBInstance> {
  await getPool();
  if (dbInstance === null) throw new Error('DuckDB instance not initialized');
  return dbInstance;
}

function send(msg: WorkerResponse): void {
  parent.post(msg);
}

// Workers run under Electron's ESM loader too, so kick off init from a named
// async function rather than top-level await.
async function initWorker(): Promise<void> {
  try {
    await getPool();
    // The settled counter goes to an owner that can read it, and to no other:
    // a process's channel would refuse the message, and 'ready' with it.
    send(parent.sharesMemory ? { kind: 'ready', settled: settledBuffer } : { kind: 'ready' });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    send({ kind: 'error', id: -1, message: `DuckDB worker init failed: ${message}` });
  }
}
void initWorker();

async function handleRequest(req: { kind: 'query'; id: number; sql: string; fresh?: boolean }): Promise<void> {
  // Check before acquiring a pool connection
  if (cancelledIds.has(req.id)) {
    cancelledIds.delete(req.id);
    send({ kind: 'error', id: req.id, message: QUERY_CANCELLED_MESSAGE });
    return;
  }

  // A `fresh` query runs on a brand-new connection that is disconnected (never
  // returned to the pool) afterward. Rollup partition builds use this: a
  // long-lived connection's buffer/cache accumulates across builds and per-month
  // time climbs (≈2s → 10s); a fresh connection per build keeps each ≈2s.
  const fresh = req.fresh === true;

  // pool/conn are hoisted and the acquisition runs inside the try so that a
  // getPool() or pool.acquire() rejection is turned into an error response by
  // the catch below — otherwise the request would never settle and the caller
  // would hang forever (and its id would leak in queuedIds).
  let pool: ResourcePool<DuckDBConnection> | undefined;
  let conn: DuckDBConnection | undefined;
  try {
    queuedIds.add(req.id);
    if (fresh) {
      buildIds.add(req.id);
      conn = await (await getInstance()).connect();
    } else {
      pool = await getPool();
      conn = await pool.acquire();
    }
    queuedIds.delete(req.id);
    send({ kind: 'started', id: req.id });

    // Check after acquiring — cancel may have arrived while queued
    if (cancelledIds.has(req.id)) {
      cancelledIds.delete(req.id);
      send({ kind: 'error', id: req.id, message: QUERY_CANCELLED_MESSAGE });
      return;
    }

    runningIds.add(req.id);
    runningConns.set(req.id, conn);
    const rows = await fetchAllRows(conn, req.sql, () => cancelledIds.has(req.id));

    // Skip serialization if cancelled during execution
    if (cancelledIds.has(req.id)) {
      cancelledIds.delete(req.id);
      send({ kind: 'error', id: req.id, message: QUERY_CANCELLED_MESSAGE });
    } else {
      send({ kind: 'rows', id: req.id, rows });
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const isCancelled = cancelledIds.has(req.id) || message.includes('INTERRUPT');
    cancelledIds.delete(req.id);
    send({ kind: 'error', id: req.id, message: isCancelled ? QUERY_CANCELLED_MESSAGE : message });
  } finally {
    queuedIds.delete(req.id);
    runningIds.delete(req.id);
    runningConns.delete(req.id);
    buildIds.delete(req.id);
    if (conn !== undefined) {
      if (fresh) conn.disconnectSync();
      else if (pool !== undefined) pool.release(conn);
    }
  }
}

async function handlePreparedRequest(req: { kind: 'prepared-query'; id: number; sql: string; params: unknown[] }): Promise<void> {
  // Check before acquiring a pool connection
  if (cancelledIds.has(req.id)) {
    cancelledIds.delete(req.id);
    send({ kind: 'error', id: req.id, message: QUERY_CANCELLED_MESSAGE });
    return;
  }

  // See handleRequest: acquisition runs inside the try so a pool failure can't
  // leave the request hung.
  let pool: ResourcePool<DuckDBConnection> | undefined;
  let conn: DuckDBConnection | undefined;
  try {
    queuedIds.add(req.id);
    pool = await getPool();
    conn = await pool.acquire();
    queuedIds.delete(req.id);
    send({ kind: 'started', id: req.id });

    // Check after acquiring — cancel may have arrived while queued
    if (cancelledIds.has(req.id)) {
      cancelledIds.delete(req.id);
      send({ kind: 'error', id: req.id, message: QUERY_CANCELLED_MESSAGE });
      return;
    }

    runningIds.add(req.id);
    runningConns.set(req.id, conn);
    const rows = await fetchAllRowsPrepared(conn, req.sql, req.params, () => cancelledIds.has(req.id));

    // Skip serialization if cancelled during execution
    if (cancelledIds.has(req.id)) {
      cancelledIds.delete(req.id);
      send({ kind: 'error', id: req.id, message: QUERY_CANCELLED_MESSAGE });
    } else {
      send({ kind: 'rows', id: req.id, rows });
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const isCancelled = cancelledIds.has(req.id) || message.includes('INTERRUPT');
    cancelledIds.delete(req.id);
    send({ kind: 'error', id: req.id, message: isCancelled ? QUERY_CANCELLED_MESSAGE : message });
  } finally {
    queuedIds.delete(req.id);
    runningIds.delete(req.id);
    runningConns.delete(req.id);
    if (pool !== undefined && conn !== undefined) pool.release(conn);
  }
}

/** Cancel what is queued or running. A view's cancel (`includeBuilds` false:
 *  sent on every navigation and date change) spares the rollup partition
 *  builds. They are not that view's queries, and a cancelled build is not
 *  retried: its month stays out of the rollup, so every query over it reads
 *  the raw export until the next warmup. Clicking around during the build at
 *  launch used to lose most of a year that way. */
function handleCancelPending(includeBuilds: boolean): void {
  const spared = (id: number): boolean => !includeBuilds && buildIds.has(id);
  for (const id of queuedIds) {
    if (!spared(id)) cancelledIds.add(id);
  }
  for (const id of runningIds) {
    if (!spared(id)) cancelledIds.add(id);
  }
  // Actively interrupt running DuckDB queries so they release pool
  // connections immediately instead of running to completion.
  keepInterruptingCancelled();
}

const REINTERRUPT_INTERVAL_MS = 25;
let reinterruptTimer: NodeJS.Timeout | null = null;

/** Interrupt the connection of every cancelled query that has not settled.
 *  Returns whether there was one. */
function interruptCancelled(): boolean {
  let pending = false;
  for (const [id, conn] of runningConns) {
    if (!cancelledIds.has(id)) continue;
    pending = true;
    try { conn.interrupt(); } catch { /* connection may already be closed */ }
  }
  return pending;
}

/** Interrupt the cancelled queries now, then again every few milliseconds
 *  until each has settled. One interrupt is not enough: DuckDB clears a
 *  connection's interrupted flag when a query begins on it, and a query in
 *  `runningConns` may not have begun. Its task waits for a free thread of
 *  libuv's pool (four by default, shared by the whole process), and a
 *  prepared query takes two tasks. An interrupt made in that gap was dropped,
 *  and the query ran to its end before it was reported cancelled. */
function keepInterruptingCancelled(): void {
  if (!interruptCancelled() || reinterruptTimer !== null) return;
  reinterruptTimer = setInterval(() => {
    if (interruptCancelled() || reinterruptTimer === null) return;
    clearInterval(reinterruptTimer);
    reinterruptTimer = null;
  }, REINTERRUPT_INTERVAL_MS);
}

async function handleConfigure(req: { kind: 'configure'; tempDir?: string; memoryGB?: number; threads?: number }): Promise<void> {
  // A sandboxed instance is locked (every SET fails) and its limits were fixed
  // at spawn; ignore rather than attempt a reconfiguration.
  if (mode.kind !== 'shared') return;
  if (dbInstance === null) return;
  const conn = await dbInstance.connect();
  try {
    await configureDuckDB(conn, { tempDir: req.tempDir, memoryGB: req.memoryGB, threads: req.threads });
  } finally {
    conn.disconnectSync();
  }
}

// Last-resort guard: the handlers settle every request themselves, but if one
// ever rejects unexpectedly we still send an error response (and clean up the
// id) so the caller never hangs waiting on a reply that won't come.
function reportUnexpectedFailure(id: number, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  cancelledIds.delete(id);
  queuedIds.delete(id);
  runningIds.delete(id);
  runningConns.delete(id);
  buildIds.delete(id);
  send({ kind: 'error', id, message: `DuckDB worker error: ${message}` });
}

parent.onMessage((msg: unknown) => {
  if (isDrainRequest(msg)) {
    handleDrain();
  } else if (isQueryRequest(msg)) {
    const { id } = msg;
    handleRequest(msg).catch((err: unknown) => { reportUnexpectedFailure(id, err); }).finally(requestSettled);
  } else if (isPreparedQueryRequest(msg)) {
    const { id } = msg;
    handlePreparedRequest(msg).catch((err: unknown) => { reportUnexpectedFailure(id, err); }).finally(requestSettled);
  } else if (isCancelRequest(msg)) {
    handleCancelPending(msg.builds === true);
  } else if (isConfigureRequest(msg)) {
    handleConfigure(msg).catch(() => undefined).finally(requestSettled);
  } else if (isCountedRequest(msg)) {
    // The owner counted it as posted and it is refused here as malformed: it
    // settles all the same, or a drain would wait for it until its deadline.
    requestSettled();
  }
});

// ---------------------------------------------------------------------------
// Graceful error handling — prevent worker crashes from taking down Electron
// ---------------------------------------------------------------------------
process.on('uncaughtException', (err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  // Notify all pending queries that they failed
  for (const id of runningIds) {
    send({ kind: 'error', id, message: `DuckDB worker error: ${message}` });
  }
  runningIds.clear();
  for (const id of queuedIds) {
    send({ kind: 'error', id, message: `DuckDB worker error: ${message}` });
  }
  queuedIds.clear();
});

process.on('unhandledRejection', (reason: unknown) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  for (const id of runningIds) {
    send({ kind: 'error', id, message: `DuckDB worker rejection: ${message}` });
  }
  runningIds.clear();
  for (const id of queuedIds) {
    send({ kind: 'error', id, message: `DuckDB worker rejection: ${message}` });
  }
  queuedIds.clear();
});
