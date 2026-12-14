import { dirname, join } from 'node:path';
import { loadPluginChoices, resolvePluginStatuses, workspaceCapabilities } from '@costgoblin/core';
import type { PluginChoices, PluginStatuses, WorkspaceCapabilities } from '@costgoblin/core';
import { readMcpEnabledSync } from '../mcp-prefs.js';
import { prefsPath, type AppContext, type IpcContext } from './context.js';

// Which plugins run in the workspace, read by the plugins handlers and by the
// MCP server (each new session lists the tools of the plugins that are on).
// Apart from handlers/plugins.ts, which switches the AI assistant through the
// MCP server, so that mcp.ts can read it without importing itself.

/** plugins.yaml sits with the workspace's other config files. */
export function pluginsPath(ctx: Pick<IpcContext, 'configPath'>): string {
  return join(dirname(ctx.configPath), 'plugins.yaml');
}

/** What the workspace's source provides. A workspace with no config yet has
 *  no source, so a plugin that needs one is unavailable in it. A config that
 *  exists but doesn't load rejects, as every other reader of it does. */
export async function capabilitiesOf(app: AppContext): Promise<WorkspaceCapabilities> {
  const config = await app.getConfig().catch((err: unknown) => {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT') return null;
    throw err;
  });
  return workspaceCapabilities(config === null ? [] : config.providers.map(p => p.type));
}

/** The AI assistant's choice is the MCP server's own opt-in, `mcp.enabled` in
 *  ui-preferences.json, which main.ts reads at launch: plugins.yaml never
 *  holds it, so the two can't disagree. */
export async function withMcpChoice(app: AppContext, choices: PluginChoices): Promise<PluginChoices> {
  return { ...choices, 'ai-assistant': readMcpEnabledSync(await prefsPath(app.ctx.stateDir, 'ui-preferences')) };
}

/** Every plugin's status in the open workspace. Read from disk each time:
 *  the file is a few lines, and an edit by hand shows on the next read. */
export async function readPluginStatuses(app: AppContext): Promise<PluginStatuses> {
  const [choices, capabilities] = await Promise.all([loadPluginChoices(pluginsPath(app.ctx)), capabilitiesOf(app)]);
  return resolvePluginStatuses(await withMcpChoice(app, choices), capabilities);
}

