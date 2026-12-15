import { unmetRequirement, type WorkspaceCapabilities } from '../sources/capabilities.js';
import { PLUGIN_IDS, type PluginId } from './ids.js';
import { PLUGINS, type PluginManifest, type PluginRegistry } from './manifest.js';

/** What the user chose for each plugin, as plugins.yaml stores it. A plugin
 *  it doesn't name takes its default. */
export type PluginChoices = Readonly<Partial<Record<PluginId, boolean>>>;

/** Whether a plugin runs in this workspace, and why.
 *  - `on`: `locked` for a plugin that is always on.
 *  - `off`: the user's choice, or the plugin's default.
 *  - `unavailable`: the source can't serve it; `reason` says why.
 *  - `blocked`: the user wants it, but a plugin it needs isn't on. */
export type PluginStatus =
  | { readonly status: 'on'; readonly locked: boolean }
  | { readonly status: 'off' }
  | { readonly status: 'unavailable'; readonly reason: string }
  | { readonly status: 'blocked'; readonly by: PluginId };

export type PluginStatuses = { readonly [K in PluginId]: PluginStatus };

/** Each plugin's status, from the user's choices and what the workspace's
 *  source provides. A plugin's dependencies come before it in `PLUGIN_IDS`
 *  (a test pins it), so one pass settles them first. `registry` is the
 *  manifest; a test passes another to try a dependency no plugin has. */
export function resolvePluginStatuses(choices: PluginChoices, capabilities: WorkspaceCapabilities, registry: PluginRegistry = PLUGINS): PluginStatuses {
  const statuses = new Map<PluginId, PluginStatus>();
  for (const id of PLUGIN_IDS) {
    statuses.set(id, statusOf(registry[id], choices, capabilities, statuses));
  }
  return mapIds(id => statuses.get(id) ?? { status: 'off' });
}

function statusOf(
  plugin: PluginManifest,
  choices: PluginChoices,
  capabilities: WorkspaceCapabilities,
  settled: ReadonlyMap<PluginId, PluginStatus>,
): PluginStatus {
  const reason = unmetRequirement(plugin.requires, capabilities);
  if (reason !== null) return { status: 'unavailable', reason };
  if (plugin.alwaysOn === true) return { status: 'on', locked: true };
  if (!(choices[plugin.id] ?? plugin.defaultOn)) return { status: 'off' };
  const missing = (plugin.dependsOn ?? []).find(dep => settled.get(dep)?.status !== 'on');
  return missing === undefined ? { status: 'on', locked: false } : { status: 'blocked', by: missing };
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

/** The choices after the user turns `id` on or off. Turning a plugin on turns
 *  on the plugins it needs, so it doesn't come up blocked. Turning one off
 *  leaves the plugins that need it as chosen: they show as blocked, and come
 *  back when it is turned on again. `registry` is the manifest, as for
 *  `resolvePluginStatuses`. */
export function withPluginChoice(choices: PluginChoices, id: PluginId, on: boolean, registry: PluginRegistry = PLUGINS): PluginChoices {
  const next = new Map<PluginId, boolean>();
  for (const other of PLUGIN_IDS) {
    const chosen = choices[other];
    if (chosen !== undefined) next.set(other, chosen);
  }
  next.set(id, on);
  if (on) {
    // Every plugin it needs, directly or through another: a dependency
    // already chosen on may itself need one that is off.
    const seen = new Set<PluginId>([id]);
    const pending = [...(registry[id].dependsOn ?? [])];
    for (let dep = pending.pop(); dep !== undefined; dep = pending.pop()) {
      // One that is always on is on whatever it depends on.
      if (seen.has(dep) || registry[dep].alwaysOn === true) continue;
      seen.add(dep);
      next.set(dep, true);
      pending.push(...(registry[dep].dependsOn ?? []));
    }
  }
  return Object.fromEntries(PLUGIN_IDS.flatMap(p => {
    const value = next.get(p);
    return value === undefined ? [] : [[p, value]];
  }));
}
