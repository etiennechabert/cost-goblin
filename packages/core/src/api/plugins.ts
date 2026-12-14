import type { PluginId } from '../plugins/ids.js';
import type { PluginStatuses } from '../plugins/state.js';
import type { ChannelMap } from './channel-map.js';

/** Which plugins run in the open workspace (plugins.yaml, read against what
 *  its billing source provides). `getPlugins` rejects when the file exists
 *  but doesn't load. `setPluginEnabled` stores the user's choice, turning on
 *  the plugins it needs, and answers every plugin's status after it; it
 *  refuses a plugin the source can't serve and one that is always on. */
export interface PluginsApi {
  getPlugins(): Promise<PluginStatuses>;
  setPluginEnabled(id: PluginId, on: boolean): Promise<PluginStatuses>;
}

export const pluginsChannels = {
  getPlugins: { channel: 'plugins:get', args: 0 },
  setPluginEnabled: { channel: 'plugins:set', args: 2 },
} satisfies ChannelMap<PluginsApi>;
