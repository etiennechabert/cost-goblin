import { ipcMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { stringify } from 'yaml';
import {
  ConfigValidationError,
  isPluginId,
  loadPluginsFile,
  logger,
  pluginChoicesToYaml,
  pluginSwitchRefusal,
  resolvePluginStatuses,
  withPluginChoice,
} from '@costgoblin/core';
import type { PluginChoices, PluginStatuses } from '@costgoblin/core';
import type { AppContext } from './context.js';
import { setMcpEnabled } from './mcp-handler.js';
import { capabilitiesOf, pluginsPath, readPluginStatuses, withMcpChoice } from './plugin-statuses.js';

export { pluginsPath, readPluginStatuses } from './plugin-statuses.js';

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
    if (id === 'ai-assistant') {
      // Starts or stops the server, and saves the choice only once that
      // worked (see applyMcpEnabled).
      await setMcpEnabled(app, on);
      logger.info('plugins:set', { plugin: id, on });
      return readPluginStatuses(app);
    }
    // A plugins.yaml that exists but doesn't load is the user's to repair:
    // this rejects on it rather than write over it.
    const stored = await loadPluginsFile(pluginsPath(ctx));
    // The AI assistant's choice is not this file's (see withMcpChoice).
    const choices: PluginChoices = Object.fromEntries(
      Object.entries(withPluginChoice(stored.choices, id, on)).filter(([plugin]) => plugin !== 'ai-assistant'),
    );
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
    return resolvePluginStatuses(await withMcpChoice(app, choices), capabilities);
  }));
}
