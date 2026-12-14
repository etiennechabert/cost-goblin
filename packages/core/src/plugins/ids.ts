/** Every plugin, by id, in the order the Settings tab lists them. Kept apart
 *  from the manifest so the registries that tag their entries with a plugin
 *  (pages, widgets, MCP tools) take the type without importing the manifest's
 *  values. */
export const PLUGIN_IDS = [
  'dashboards',
  'explorer',
  'trends',
  'digest',
  'forecast',
  'budgets',
  'baselines',
  'tags',
  'commitments',
  'findings',
  'ai-assistant',
  'sharing',
] as const;

export type PluginId = (typeof PLUGIN_IDS)[number];

const IDS: ReadonlySet<string> = new Set(PLUGIN_IDS);

export function isPluginId(value: string): value is PluginId {
  return IDS.has(value);
}
