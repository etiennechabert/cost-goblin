import { PLUGIN_IDS } from '../plugins/ids.js';
import type { PluginChoices } from '../plugins/state.js';

/** YAML-ready shape of plugins.yaml, in the manifest's order. */
export function pluginChoicesToYaml(choices: PluginChoices): { plugins: Record<string, boolean> } {
  return {
    plugins: Object.fromEntries(PLUGIN_IDS.flatMap(id => {
      const value = choices[id];
      return value === undefined ? [] : [[id, value]];
    })),
  };
}
