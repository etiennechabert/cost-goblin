import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeApp, launchApp, navigateTo } from './helpers.js';

// ---------------------------------------------------------------------------
// MCP DuckDB sandbox (#594): the embedded MCP server runs every query on a
// dedicated, locked-down DuckDB worker. Driven through the real app so the
// desktop wiring (canonical allow-list, spill dir, fail-closed start, the
// generic refusal message) is exercised, not just the core builder.
// ---------------------------------------------------------------------------

const MCP_PORT = 19631;
const MCP_BASE = `http://127.0.0.1:${String(MCP_PORT)}`;
const CANARY = 'CANARY-E2E-MCP-SECRET-594';
const REFUSAL = 'Query tried to read outside the CostGoblin workspace; only the costs data can be queried.';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

interface ToolText { text: string; isError: boolean }

async function waitForMcp(tokenFile: string): Promise<string> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${MCP_BASE}/health`);
      if (res.ok && existsSync(tokenFile)) return readFileSync(tokenFile, 'utf-8').trim();
    } catch { /* not listening yet */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('MCP server did not come up');
}

async function openSession(base: string, token: string): Promise<(name: string, args: Record<string, unknown>) => Promise<ToolText>> {
  let sessionId = '';
  let nextId = 1;
  const headers = (): Record<string, string> => ({
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
    'Authorization': `Bearer ${token}`,
    ...(sessionId.length > 0 ? { 'Mcp-Session-Id': sessionId, 'Mcp-Protocol-Version': '2025-03-26' } : {}),
  });
  async function rpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid !== null) sessionId = sid;
    const dataLine = (await res.text()).split('\n').find(l => l.startsWith('data: '));
    if (dataLine === undefined) throw new Error(`no data line for ${method}`);
    const parsed: unknown = JSON.parse(dataLine.slice(6));
    if (!isRecord(parsed)) throw new Error('bad response');
    return parsed['result'];
  }
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'e2e', version: '0.0.0' } });
  await fetch(`${base}/mcp`, { method: 'POST', headers: headers(), body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  return async (name, args) => {
    const result = await rpc('tools/call', { name, arguments: args });
    if (!isRecord(result) || !Array.isArray(result['content'])) throw new Error('bad tool result');
    const first: unknown = result['content'][0];
    const text = isRecord(first) && typeof first['text'] === 'string' ? first['text'] : '';
    return { text, isError: result['isError'] === true };
  };
}

test.describe('MCP queries run on a sandboxed DuckDB instance', () => {
  let mcpApp: ElectronApplication | undefined;
  let scratch: string;
  let callTool: (name: string, args: Record<string, unknown>) => Promise<ToolText>;
  const dateRange = { start: '2026-01-01', end: '2026-01-31' };

  test.beforeAll(async () => {
    test.setTimeout(60_000);
    scratch = mkdtempSync(join(tmpdir(), 'costgoblin-e2e-mcp-'));
    const userDataDir = join(scratch, 'userData');
    writeFileSync(join(scratch, 'creds.txt'), `aws_secret_access_key = ${CANARY}\n`);
    // The server is opt-in: a saved `mcp.enabled: true` is what starts it at launch.
    mcpApp = await launchApp({
      env: { COSTGOBLIN_USER_DATA_DIR: userDataDir, COSTGOBLIN_MCP_PORT: String(MCP_PORT) },
      stateFiles: { 'ui-preferences.json': JSON.stringify({ mcp: { enabled: true } }) },
    });
    await mcpApp.firstWindow();
    const token = await waitForMcp(join(userDataDir, 'mcp-auth-token'));
    callTool = await openSession(MCP_BASE, token);
  });

  test.afterAll(async () => {
    await closeApp(mcpApp);
    rmSync(scratch, { recursive: true, force: true });
  });

  test('run_sql still queries the costs data', async () => {
    const { text, isError } = await callTool('run_sql', { sql: 'SELECT COUNT(*) AS n FROM costs', dateRange });
    expect(isError).toBe(false);
    expect(text).toContain('Query Result');
    expect(text).toMatch(/Latest day: \d{4}-\d{2}-\d{2}/);
  });

  // The worker hands rows back by structured clone, which drops DuckDB's value
  // classes: a DATE, TIMESTAMP or DECIMAL used to come back as an empty cell.
  test('run_sql returns dates, timestamps and decimals through the worker', async () => {
    const { text, isError } = await callTool('run_sql', {
      sql: "SELECT MIN(usage_date) AS d, date_trunc('month', MIN(usage_date)) AS m, 0.0732 AS dec FROM costs",
      dateRange,
      format: 'json',
    });
    expect(isError).toBe(false);
    const parsed: unknown = JSON.parse(text);
    expect(parsed).toMatchObject({
      tables: [{ columns: [{ key: 'd', type: 'string' }, { key: 'm', type: 'string' }, { key: 'dec', type: 'number' }] }],
    });
    const tables = isRecord(parsed) ? parsed['tables'] : undefined;
    const table: unknown = Array.isArray(tables) ? tables[0] : undefined;
    const rows = isRecord(table) ? table['rows'] : undefined;
    const row: unknown = Array.isArray(rows) ? rows[0] : undefined;
    expect(Array.isArray(row) ? row.slice(1) : row).toEqual(['2026-01-01 00:00:00', 0.0732]);
    expect(Array.isArray(row) ? row[0] : row).toMatch(/^2026-01-\d{2}$/);
  });

  test('a guard-bypassing read gets the generic refusal and no file contents', async () => {
    const creds = join(scratch, 'creds.txt').replaceAll('\\', '/');
    const { text, isError } = await callTool('run_sql', {
      sql: `SELECT 1 AS "a'b", * FROM read_text('${creds}')`,
      dateRange,
    });
    expect(isError).toBe(true);
    expect(text).toContain(REFUSAL);
    expect(text).not.toContain(CANARY);
    expect(text).not.toContain('Permission Error');
    expect(text).not.toContain(scratch);
  });

  // allowed_directories grants write as well as read, so the workspace's own
  // data dir is the target that matters. The payload survives run_sql's
  // wrapping (it closes the wrapper's subquery, stacks the COPY and reopens
  // one for the wrapper's tail) and the validator (the `"'"` alias desyncs
  // its quote scrubber, hiding both `;`), so only the worker's one-SELECT
  // gate stands between it and the disk.
  test('a stacked COPY into the workspace data dir is refused and writes nothing', async () => {
    const dataDir = await mcpApp?.evaluate(() => process.env['COSTGOBLIN_DATA_DIR'] ?? '');
    expect(dataDir).toBeTruthy();
    const target = join(realpathSync(dataDir ?? ''), 'e2e-stacked-copy.csv').replaceAll('\\', '/');
    try {
      const { text, isError } = await callTool('run_sql', {
        sql: `SELECT 1 AS "'") AS x; COPY (SELECT 42 AS v) TO '${target}' (FORMAT CSV); SELECT * FROM (SELECT 1 AS "'"`,
        dateRange,
      });
      expect(isError).toBe(true);
      expect(text).toContain('Only a single SELECT statement can run');
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(target, { force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// MCP opt-in (#599): a default launch leaves the MCP port closed; Enable in
// Settings → AI Assistant starts the server, Disable stops it. The token is
// accepted only from the Authorization header. The same default launch also
// hosts the renderer sandbox check, which needs no launch of its own.
// ---------------------------------------------------------------------------

const OPT_IN_PORT = 19632;
const OPT_IN_BASE = `http://127.0.0.1:${String(OPT_IN_PORT)}`;

/** 'listening' when /health answers, 'refused' when nothing is on the port. */
async function probeHealth(): Promise<'listening' | 'refused'> {
  try {
    const res = await fetch(`${OPT_IN_BASE}/health`);
    return res.ok ? 'listening' : 'refused';
  } catch {
    return 'refused';
  }
}

test.describe('the MCP server is opt-in', () => {
  let optApp: ElectronApplication | undefined;
  let optPage: Page;
  let scratch: string;
  let tokenFile: string;

  test.beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'costgoblin-e2e-mcp-optin-'));
    const userDataDir = join(scratch, 'userData');
    tokenFile = join(userDataDir, 'mcp-auth-token');
    optApp = await launchApp({ env: { COSTGOBLIN_USER_DATA_DIR: userDataDir, COSTGOBLIN_MCP_PORT: String(OPT_IN_PORT) } });
    optPage = await optApp.firstWindow();
    await expect(optPage).toHaveTitle('CostGoblin');
  });

  test.afterAll(async () => {
    await closeApp(optApp);
    rmSync(scratch, { recursive: true, force: true });
  });

  test('renderer is sandboxed', async () => {
    const sandboxed = await optPage.evaluate(() => {
      const debug: unknown = Reflect.get(globalThis, 'costgoblinDebug');
      const isSandboxed: unknown = typeof debug === 'object' && debug !== null ? Reflect.get(debug, 'isSandboxed') : undefined;
      return typeof isSandboxed === 'function' && Reflect.apply(isSandboxed, debug, []) === true;
    });
    expect(sandboxed).toBe(true);
  });

  // libuv has one thread pool per process, 4 threads unless told otherwise,
  // and every DuckDB call in flight holds one. With them all held, the main
  // process's own file reads waited behind multi-second queries and a cancel
  // sent to a call that had not started was lost. The app sizes the pool as
  // its first import (uv-threadpool-init.ts), which only works while nothing
  // uses the pool before that: this fails if a later import ever does. Named
  // pipes stand in for the calls: opening one holds a thread and no CPU.
  test('a file read still gets a libuv thread while six are held', async () => {
    test.skip(process.platform === 'win32', 'needs mkfifo');
    if (optApp === undefined) throw new Error('the app was not launched');
    const read = await optApp.evaluate(async (_modules, dir) => {
      const fs = process.getBuiltinModule('node:fs');
      const { execFileSync } = process.getBuiltinModule('node:child_process');
      const pipes = Array.from({ length: 6 }, (_, i) => `${dir}/held-${String(i)}`);
      for (const pipe of pipes) execFileSync('mkfifo', [pipe]);
      // Each open blocks one pool thread until its pipe has a writer.
      const held = pipes.map(pipe => fs.promises.open(pipe, 'r'));
      const outcome = await Promise.race([
        fs.promises.stat(dir).then(() => 'served'),
        new Promise<string>((resolve) => { setTimeout(() => { resolve('starved'); }, 3_000); }),
      ]);
      // A read-write open never blocks, and gives every pipe its writer.
      const writers = pipes.map(pipe => fs.openSync(pipe, fs.constants.O_RDWR));
      for (const reader of await Promise.all(held)) await reader.close();
      for (const writer of writers) fs.closeSync(writer);
      return outcome;
    }, scratch);
    expect(read).toBe('served');
  });

  test('nothing listens until Enable; Disable closes the port again', async () => {
    test.setTimeout(60_000);
    // main() runs its launch-time check right after the window loads, long
    // before the settings view below is on screen.
    await navigateTo(optPage, 'AI Assistant', 'AI Assistant');
    await expect(optPage.getByText('MCP server stopped')).toBeVisible();
    expect(await probeHealth()).toBe('refused');

    await optPage.getByRole('button', { name: 'Enable', exact: true }).click();
    await expect(optPage.getByText('MCP server running')).toBeVisible({ timeout: 25_000 });
    expect(await probeHealth()).toBe('listening');

    // Header-only auth: the valid token in the query string is refused.
    const token = readFileSync(tokenFile, 'utf-8').trim();
    const viaQuery = await fetch(`${OPT_IN_BASE}/mcp?token=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'e2e', version: '0.0.0' } },
      }),
    });
    expect(viaQuery.status).toBe(401);

    await optPage.getByRole('button', { name: 'Disable', exact: true }).click();
    await expect(optPage.getByText('MCP server stopped')).toBeVisible({ timeout: 15_000 });
    expect(await probeHealth()).toBe('refused');
  });

  // Stopping the server ends its DuckDB worker thread. Ending that thread under
  // a running query used to abort the main process ("libc++abi: terminating due
  // to uncaught exception of type Napi::Error"): the whole app, gone.
  test('Disable while an MCP query is running leaves the app up', async () => {
    test.setTimeout(90_000);
    await optPage.getByRole('button', { name: 'Enable', exact: true }).click();
    await expect(optPage.getByText('MCP server running')).toBeVisible({ timeout: 25_000 });
    const callTool = await openSession(OPT_IN_BASE, readFileSync(tokenFile, 'utf-8').trim());

    // Tens of seconds of work for DuckDB, so it is still running at Disable.
    const slow = callTool('run_sql', {
      sql: 'SELECT count(*) AS n FROM range(200000) a, range(200000) b',
      dateRange: { start: '2026-01-01', end: '2026-01-31' },
    }).then(
      (result) => (result.isError ? `failed: ${result.text}` : `answered: ${result.text}`),
      (err: unknown) => `dropped: ${String(err)}`,
    );
    // Long enough for the tool call to reach DuckDB and start executing.
    await new Promise(r => setTimeout(r, 1500));

    await optPage.getByRole('button', { name: 'Disable', exact: true }).click();
    await expect(optPage.getByText('MCP server stopped')).toBeVisible({ timeout: 15_000 });
    expect(await probeHealth()).toBe('refused');

    // The query was cut short rather than left to finish: its caller got an
    // error or a closed connection, never rows.
    expect(await slow).not.toMatch(/^answered/);

    // The main process is still there, and still serving the window.
    expect(optApp?.process().exitCode).toBeNull();
    expect(await optApp?.evaluate(({ app }) => app.isReady())).toBe(true);
    await optPage.getByRole('button', { name: 'Enable', exact: true }).click();
    await expect(optPage.getByText('MCP server running')).toBeVisible({ timeout: 25_000 });
    expect(await probeHealth()).toBe('listening');
  });
});
