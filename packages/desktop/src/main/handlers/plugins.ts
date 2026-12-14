import { ipcMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { stringify } from 'yaml';
import {
  ConfigValidationError,
  isPluginId,
  loadPluginChoices,
  loadPluginsFile,
  logger,
  pluginChoicesToYaml,
  pluginSwitchRefusal,
  resolvePluginStatuses,
  withPluginChoice,
  workspaceCapabilities,
} from '@costgoblin/core';
import type { PluginStatuses, WorkspaceCapabilities } from '@costgoblin/core';
import type { AppContext, IpcContext } from './context.js';

/** plugins.yaml sits with the workspace's other config files. */
export function pluginsPath(ctx: Pick<IpcContext, 'configPath'>): string {
  return join(dirname(ctx.configPath), 'plugins.yaml');
}

/** What the workspace's source provides. A workspace with no config yet has
 *  no source, so a plugin that needs one is unavailable in it. A config that
 *  exists but doesn't load rejects, as every other reader of it does. */
async function capabilitiesOf(app: AppContext): Promise<WorkspaceCapabilities> {
  const config = await app.getConfig().catch((err: unknown) => {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT') return null;
    throw err;
  });
  return workspaceCapabilities(config === null ? [] : config.providers.map(p => p.type));
}

/** Every plugin's status in the open workspace. Read from disk each time:
 *  the file is a few lines, and an edit by hand shows on the next read. */
export async function readPluginStatuses(app: AppContext): Promise<PluginStatuses> {
  const [choices, capabilities] = await Promise.all([loadPluginChoices(pluginsPath(app.ctx)), capabilitiesOf(app)]);
  return resolvePluginStatuses(choices, capabilities);
}

export function registerPluginsHandlers(app: AppContext): void {
  const { ctx } = app;
  // Each switch reads plugins.yaml, changes one plugin and writes it back, so
  // two switches in flight at once would each write over the other's change.
  // They run one after the other.
  let switchTail: Promise<unknown> = Promise.resolve();
  function oneAtATime<T>(op: () => Promise<T>): Promise<T> {
    const result = switchTail.then(op, op);
    switchTail = result.catch(() => undefined);
    return result;
  }

  ipcMain.handle('plugins:get', (): Promise<PluginStatuses> => readPluginStatuses(app));

  ipcMain.handle('plugins:set', (_event, id: unknown, on: unknown): Promise<PluginStatuses> => oneAtATime(async () => {
    if (typeof id !== 'string' || !isPluginId(id)) throw new ConfigValidationError(`Unknown plugin: ${String(id)}`);
    if (typeof on !== 'boolean') throw new ConfigValidationError('plugins:set needs true or false');
    const capabilities = await capabilitiesOf(app);
    const refusal = pluginSwitchRefusal(id, on, capabilities);
    if (refusal !== null) throw new ConfigValidationError(refusal);
    // A plugins.yaml that exists but doesn't load is the user's to repair:
    // this rejects on it rather than write over it.
    const stored = await loadPluginsFile(pluginsPath(ctx));
    const choices = withPluginChoice(stored.choices, id, on);
    // Written beside the file and renamed over it, so a crash mid-write
    // leaves the choices as they were.
    const path = pluginsPath(ctx);
    const tmpPath = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmpPath, stringify(pluginChoicesToYaml(choices, stored.others)));
      await rename(tmpPath, path);
    } catch (err: unknown) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
    logger.info('plugins:set', { plugin: id, on });
    return resolvePluginStatuses(choices, capabilities);
  }));
}
