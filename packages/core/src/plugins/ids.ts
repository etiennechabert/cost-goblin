/** Every plugin, by id, in the order the Settings tab lists them inside each
 *  of its groups (`pluginGroups`: by the billing sources that feed them).
 *  Kept apart from the manifest so the registries that tag their entries with
 *  a plugin (pages, widgets, MCP tools) take the type without importing the
 *  manifest's values. */
export const PLUGIN_IDS = [
  'dashboards',
  'explorer',
  'trends',
  'digest',
  'budgets',
  'baselines',
  'tags',
  'commitments',
  'findings',
  'ai-assistant',
] as const;

export type PluginId = (typeof PLUGIN_IDS)[number];

const IDS: ReadonlySet<string> = new Set(PLUGIN_IDS);

export function isPluginId(value: string): value is PluginId {
  return IDS.has(value);
}
