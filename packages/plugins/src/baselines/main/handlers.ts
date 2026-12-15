import { BrowserWindow, ipcMain } from 'electron';
import type { AppContext } from '@costgoblin/desktop/plugin-kit';
import {
  parseBaselineId,
  parseChildDimension,
  parseCreateInput,
  parseDiscoveryConfig,
  parseListParams,
  parseRecomputeOptions,
  parseUpdatePatch,
} from './payloads.js';

export function registerBaselinesHandlers(app: AppContext): void {
  const store = app.baselineStore;
  const deps = app.baselineEngineDeps;

  // Broadcast recompute/discovery progress so the list can refresh live —
  // mirrors the rollup:status-changed / update:status-changed channels.
  store.onStatusChanged((status) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('baselines:status-changed', status);
  });

  ipcMain.handle('baselines:list', (_e, params: unknown) => store.list(deps, parseListParams(params)));
  ipcMain.handle('baselines:get', (_e, id: unknown) => store.getDetail(deps, parseBaselineId(id, 'baselines:get')));
  ipcMain.handle('baselines:create', async (_e, input: unknown) => store.create(deps, await parseCreateInput(input, () => deps.getQueryDimensions())));
  ipcMain.handle('baselines:update', (_e, id: unknown, patch: unknown) => store.update(deps, parseBaselineId(id, 'baselines:update'), parseUpdatePatch(patch)));
  ipcMain.handle('baselines:delete', (_e, id: unknown) => store.delete(deps, parseBaselineId(id, 'baselines:delete')));
  ipcMain.handle('baselines:recompute', (_e, opts: unknown) => store.recompute(deps, parseRecomputeOptions(opts)));
  ipcMain.handle('baselines:snapshots', (_e, id: unknown) => store.getSnapshots(deps, parseBaselineId(id, 'baselines:snapshots')));
  ipcMain.handle('baselines:drift', (_e, id: unknown, childDimension: unknown) => store.getDrift(deps, parseBaselineId(id, 'baselines:drift'), parseChildDimension(childDimension)));
  ipcMain.handle('baselines:get-config', async () => { await store.load(deps); return store.getConfigState(); });
  ipcMain.handle('baselines:set-config', (_e, config: unknown) => store.setConfig(deps, parseDiscoveryConfig(config)));
  ipcMain.handle('baselines:reset-config', () => store.resetConfig(deps));
  ipcMain.handle('baselines:status', () => store.getStatus());
}
