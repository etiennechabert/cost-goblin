import { ipcMain } from 'electron';
import { startMcpServer, stopMcpServer, isMcpServerRunning, getMcpToken, regenerateMcpToken } from '../mcp.js';
import { applyMcpEnabled, persistMcpEnabled } from '../mcp-prefs.js';
import { type AppContext, prefsPath } from './context.js';

/** Turn the embedded MCP server on or off and save the choice: what both
 *  Settings › AI Assistant and the AI assistant's switch in Settings ›
 *  Plugins do. The choice is saved in the workspace's ui-preferences.json and
 *  read once at launch (main.ts); see applyMcpEnabled for the ordering and the
 *  payload check. */
export async function setMcpEnabled(app: AppContext, value: unknown): Promise<void> {
  const file = await prefsPath(app.ctx.stateDir, 'ui-preferences');
  await applyMcpEnabled(value, {
    persist: (enabled) => persistMcpEnabled(file, enabled),
    start: () => startMcpServer(app),
    stop: stopMcpServer,
    isRunning: isMcpServerRunning,
  });
}

export function registerMcpHandlers(app: AppContext): void {
  ipcMain.handle('mcp:get-running', (): boolean => {
    return isMcpServerRunning();
  });

  // Enable/Disable from Settings → AI Assistant.
  ipcMain.handle('mcp:set-running', (_event, value: unknown): Promise<void> => setMcpEnabled(app, value));

  ipcMain.handle('mcp:get-token', (): string => {
    return getMcpToken();
  });

  ipcMain.handle('mcp:regenerate-token', (): Promise<string> => {
    return regenerateMcpToken();
  });
}
