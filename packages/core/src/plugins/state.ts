import { unmetRequirement, type WorkspaceCapabilities } from '../sources/capabilities.js';
import { PLUGIN_IDS, type PluginId } from './ids.js';
import { PLUGINS } from './manifest.js';

/** What the user chose for each plugin, as plugins.yaml stores it. A plugin
 *  it doesn't name takes its default. */
export type PluginChoices = Readonly<Partial<Record<PluginId, boolean>>>;

/** Whether a plugin runs in this workspace, and why.
 *  - `on`: `locked` for a plugin that is always on.
 *  - `off`: the user's choice, or the plugin's default.
 *  - `unavailable`: the source can't serve it; `reason` says why. */
export type PluginStatus =
  | { readonly status: 'on'; readonly locked: boolean }
  | { readonly status: 'off' }
  | { readonly status: 'unavailable'; readonly reason: string };

export type PluginStatuses = { readonly [K in PluginId]: PluginStatus };

/** Each plugin's status, from the user's choices and what the workspace's
 *  source provides. */
export function resolvePluginStatuses(choices: PluginChoices, capabilities: WorkspaceCapabilities): PluginStatuses {
  return mapIds(id => statusOf(id, choices, capabilities));
}

function statusOf(id: PluginId, choices: PluginChoices, capabilities: WorkspaceCapabilities): PluginStatus {
  const plugin = PLUGINS[id];
  const reason = unmetRequirement(plugin.requires, capabilities);
  if (reason !== null) return { status: 'unavailable', reason };
  if (plugin.alwaysOn === true) return { status: 'on', locked: true };
  return (choices[id] ?? plugin.defaultOn) ? { status: 'on', locked: false } : { status: 'off' };
}

function mapIds<T>(f: (id: PluginId) => T): { readonly [K in PluginId]: T } {
  return {
    dashboards: f('dashboards'),
    explorer: f('explorer'),
    trends: f('trends'),
    digest: f('digest'),
    budgets: f('budgets'),
    baselines: f('baselines'),
    tags: f('tags'),
    commitments: f('commitments'),
    findings: f('findings'),
    'ai-assistant': f('ai-assistant'),
  };
}

export function isPluginOn(statuses: PluginStatuses, id: PluginId): boolean {
  return statuses[id].status === 'on';
}

/** Why `id` can't be switched `on` (or off) in this workspace, or null when
 *  it can. A plugin the source can't serve stays off whatever is stored, so
 *  its switch is refused either way; one that is always on has no switch. */
export function pluginSwitchRefusal(id: PluginId, on: boolean, capabilities: WorkspaceCapabilities): string | null {
  const plugin = PLUGINS[id];
  const reason = unmetRequirement(plugin.requires, capabilities);
  if (reason !== null) {
    return on
      ? `${plugin.label} can't be turned on in this workspace: ${reason}`
      : `${plugin.label} isn't available in this workspace, so it has no switch: ${reason}`;
  }
  if (plugin.alwaysOn === true) return `${plugin.label} is always on.`;
  return null;
}

/** The choices after the user turns `id` on or off, the others as chosen,
 *  in the manifest's order. */
export function withPluginChoice(choices: PluginChoices, id: PluginId, on: boolean): PluginChoices {
  return Object.fromEntries(PLUGIN_IDS.flatMap(p => {
    const value = p === id ? on : choices[p];
    return value === undefined ? [] : [[p, value]];
  }));
}
