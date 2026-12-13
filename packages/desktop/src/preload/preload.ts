// The Sentry IPC bridge the renderer SDK uses to forward events to the main
// process. REQUIRED with sandbox: true + contextIsolation (the renderer has no
// Node/DSN of its own). Imported from the side-effect-free entry so it goes
// through the bridge gate below like every other exposure: the default
// '@sentry/electron/preload' entry hooks up on import, in any document. It's
// inert until the renderer SDK is actually initialised (i.e. after opt-in).
import { hookupIpc } from '@sentry/electron/preload-namespaced';
import { contextBridge, ipcRenderer } from 'electron';
import type { CostApi, DigestEvent, SyncLogLine } from '@costgoblin/core';
import {
  CANCEL_PENDING_QUERIES_CHANNEL,
  CLEAR_COMPLETED_QUERY_LOG_CHANNEL,
  COST_API_CHANNELS,
  DIGEST_EVENT,
  SYNC_LOG_APPEND_EVENT,
} from '@costgoblin/core/api';
import { parseFixedNow } from '@costgoblin/core/clock';
import { isTrustedNavigation, trustedRendererFromArgv } from '../main/window-security.js';
import { bridge } from './bridge.js';

// ---------------------------------------------------------------------------
// Bridge gate — expose nothing to any document but the app's own renderer.
// A main-frame navigation re-runs this preload on whatever page it lands on;
// main.ts passes the one trusted renderer URL via additionalArguments, and
// every exposeInMainWorld below goes through this check. window-security.ts
// is pure (no node: imports), so it bundles into the sandboxed preload.
// ---------------------------------------------------------------------------
const bridgeAllowed = isTrustedNavigation(globalThis.location.href, trustedRendererFromArgv(process.argv), process.platform);
const exposeInMainWorld = (key: string, api: unknown): void => { if (bridgeAllowed) contextBridge.exposeInMainWorld(key, api); };
// Before any renderer init (the preload runs first), and only for the app's
// own document: a foreign one gets no __SENTRY_IPC__ either.
if (bridgeAllowed) hookupIpc();

// ---------------------------------------------------------------------------
// Debug query log entry — mirrors QueryLogEntry from main/query-log.ts
// ---------------------------------------------------------------------------
interface DebugQueryLogEntry {
  readonly id: number;
  readonly sql: string;
  readonly paramCount: number;
  readonly status: 'queued' | 'running' | 'success' | 'error';
  readonly startedAt: number;
  readonly durationMs: number | null;
  readonly rowCount: number | null;
  readonly error: string | null;
  readonly materialized: boolean;
  readonly cached: boolean;
  readonly origin: string | null;
}

// ---------------------------------------------------------------------------
// Performance instrumentation — active only when COSTGOBLIN_PERF_MODE=1
// ---------------------------------------------------------------------------
const perfMode = process.env['COSTGOBLIN_PERF_MODE'] === '1';

interface IpcTiming {
  readonly channel: string;
  readonly durationMs: number;
  readonly timestamp: string;
}

const ipcTimings: IpcTiming[] = [];
let inFlightCount = 0;

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const start = perfMode ? performance.now() : 0;
  const isDebug = channel.startsWith('debug:');
  if (!isDebug) inFlightCount++;
  const result = ipcRenderer.invoke(channel, ...args) as Promise<T>;
  return result.finally(() => {
    if (!isDebug) inFlightCount--;
    if (perfMode) {
      ipcTimings.push({
        channel,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        timestamp: new Date().toISOString(),
      });
    }
  });
}

// Every plain CostApi method is one `invoke` of the channel its plugin's
// channel map names (packages/core/src/api/). Only the methods that are more
// than that are written here.
const api: CostApi = {
  ...bridge(invoke, COST_API_CHANNELS),
  subscribeSyncLog(listener: (line: SyncLogLine) => void): () => void {
    const handler = (_event: unknown, line: SyncLogLine): void => { listener(line); };
    ipcRenderer.on(SYNC_LOG_APPEND_EVENT, handler);
    return () => { ipcRenderer.removeListener(SYNC_LOG_APPEND_EVENT, handler); };
  },
  cancelPendingQueries(): Promise<void> {
    void invoke<undefined>(CLEAR_COMPLETED_QUERY_LOG_CHANNEL);
    // Use ipcRenderer directly — cancel calls shouldn't inflate the in-flight badge
    return (ipcRenderer.invoke(CANCEL_PENDING_QUERIES_CHANNEL) as Promise<undefined>).then(() => undefined);
  },
  subscribeDigest(listener: (event: DigestEvent) => void): () => void {
    const handler = (_event: unknown, event: DigestEvent): void => { listener(event); };
    ipcRenderer.on(DIGEST_EVENT, handler);
    return () => { ipcRenderer.removeListener(DIGEST_EVENT, handler); };
  },
};

exposeInMainWorld('costgoblin', api);

exposeInMainWorld('costgoblinBaselines', {
  getStatus(): Promise<unknown> {
    return invoke<unknown>('baselines:status');
  },
  onStatusChanged(callback: (status: unknown) => void): () => void {
    const handler = (_event: unknown, status: unknown): void => { callback(status); };
    ipcRenderer.on('baselines:status-changed', handler);
    return () => { ipcRenderer.removeListener('baselines:status-changed', handler); };
  },
});

exposeInMainWorld('costgoblinUpdate', {
  checkForUpdates(): Promise<void> {
    return invoke<undefined>('update:check').then(() => undefined);
  },
  downloadUpdate(): Promise<void> {
    return invoke<undefined>('update:download').then(() => undefined);
  },
  quitAndInstall(): void {
    ipcRenderer.invoke('update:quit-and-install').catch(() => undefined);
  },
  relaunch(postSetup?: boolean): void {
    ipcRenderer.invoke('app:relaunch', postSetup === true).catch(() => undefined);
  },
  onStatusChanged(callback: (status: unknown) => void): () => void {
    const handler = (_event: unknown, status: unknown): void => { callback(status); };
    ipcRenderer.on('update:status-changed', handler);
    return () => { ipcRenderer.removeListener('update:status-changed', handler); };
  },
  getAppVersion(): Promise<string> {
    return invoke<string>('update:get-app-version');
  },
  getStatus(): Promise<unknown> {
    return invoke<unknown>('update:get-status');
  },
  getCheckOnStartup(): Promise<unknown> {
    return invoke<unknown>('update:get-check-on-startup');
  },
  setCheckOnStartup(value: boolean): Promise<void> {
    return invoke<undefined>('update:set-check-on-startup', value).then(() => undefined);
  },
});

exposeInMainWorld('costgoblinRollup', {
  getStatus(): Promise<unknown> {
    return invoke<unknown>('rollup:get-status');
  },
  getStats(): Promise<unknown> {
    return invoke<unknown>('rollup:get-stats');
  },
  onStatusChanged(callback: (status: unknown) => void): () => void {
    const handler = (_event: unknown, status: unknown): void => { callback(status); };
    ipcRenderer.on('rollup:status-changed', handler);
    return () => { ipcRenderer.removeListener('rollup:status-changed', handler); };
  },
});

exposeInMainWorld('costgoblinEngine', {
  getStatus(): Promise<unknown> {
    return invoke<unknown>('engine:get-status');
  },
  onStatusChanged(callback: (status: unknown) => void): () => void {
    const handler = (_event: unknown, status: unknown): void => { callback(status); };
    ipcRenderer.on('engine:status-changed', handler);
    return () => { ipcRenderer.removeListener('engine:status-changed', handler); };
  },
  restart(): Promise<void> {
    return invoke<undefined>('engine:restart').then(() => undefined);
  },
  resumeRollupBuilds(): Promise<void> {
    return invoke<undefined>('engine:resume-rollup-builds').then(() => undefined);
  },
});

exposeInMainWorld('costgoblinDebug', {
  isDev(): boolean { return process.env['NODE_ENV'] === 'development'; },
  isE2E(): boolean { return process.env['COSTGOBLIN_E2E'] === '1'; },
  /** COSTGOBLIN_NOW, parsed to epoch ms — e2e runs pin the renderer clock so
   *  relative date presets land inside the fixture data window. Null when the
   *  variable is unset or unparseable (every real launch). Same parser as the
   *  main process's clock (main.ts), so the two processes agree on "today". */
  fakeNowMs(): number | null {
    return parseFixedNow(process.env['COSTGOBLIN_NOW']);
  },
  getMemoryMB(): Promise<number> { return invoke<number>('debug:get-memory-mb'); },
  getGitBranch(): Promise<string | null> { return invoke<string | null>('debug:get-git-branch'); },
  getBranchPr(): Promise<BranchPrInfo | null> { return invoke<BranchPrInfo | null>('debug:get-branch-pr'); },
  isSandboxed(): boolean { return process.sandboxed; },
  getInFlightCount(): number { return inFlightCount; },
  getQueryLog(): Promise<DebugQueryLogEntry[]> {
    return invoke<DebugQueryLogEntry[]>('debug:get-query-log');
  },
  runExplain(queryId: number): Promise<string> {
    return invoke<string>('debug:run-explain', queryId);
  },
  clearLog(): Promise<void> {
    return invoke<undefined>('debug:clear-query-log').then(() => undefined);
  },
});

if (perfMode) {
  exposeInMainWorld('costgoblinPerf', {
    getIpcTimings(): IpcTiming[] { return [...ipcTimings]; },
    clearIpcTimings(): void { ipcTimings.length = 0; },
    startCpuProfile(): Promise<undefined> { return invoke<undefined>('perf:start-cpu-profile'); },
    stopCpuProfile(label: string): Promise<{ path: string }> {
      return invoke<{ path: string }>('perf:stop-cpu-profile', label);
    },
  });
}
