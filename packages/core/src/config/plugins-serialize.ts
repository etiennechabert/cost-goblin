import { PLUGIN_IDS } from '../plugins/ids.js';
import type { PluginChoices } from '../plugins/state.js';

/** YAML-ready shape of plugins.yaml: the choices in the manifest's order,
 *  then the ones kept for plugins this version doesn't know (`others`). */
export function pluginChoicesToYaml(
  choices: PluginChoices,
  others: readonly (readonly [string, boolean])[] = [],
): { plugins: Record<string, boolean> } {
  return {
    plugins: Object.fromEntries([
      ...PLUGIN_IDS.flatMap(id => {
        const value = choices[id];
        return value === undefined ? [] : [[id, value] as const];
      }),
      ...others,
    ]),
  };
}
