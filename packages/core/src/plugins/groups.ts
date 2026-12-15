import type { Capability } from '../sources/capabilities.js';
import { SOURCE_CAPABILITIES } from '../sources/capabilities.js';
import { PROVIDER_TYPES } from '../sources/registry.js';
import type { ProviderType } from '../types/config.js';
import { PLUGIN_IDS } from './ids.js';
import type { PluginId } from './ids.js';
import type { PluginManifest } from './manifest.js';
import { PLUGINS } from './manifest.js';

/** The color a group is drawn in, on costgoblin.com and in Settings ›
 *  Plugins: emerald for what is always on, a quiet slate for what every
 *  source feeds, a vendor's own color for what one source feeds, and a shared
 *  violet for what several (but not all) do. */
export type PluginGroupTone = 'core' | 'all' | 'vendors' | `source-${ProviderType}`;

/** Where a plugin is listed: by which billing sources can feed it. */
export interface PluginGroup {
  /** 'always', 'all', or the feeding source types joined by '+' ('aws'). */
  readonly key: string;
  readonly label: string;
  /** Groups are listed by rank, lowest first: always on, then every source,
   *  then the vendor-specific ones, widest first. */
  readonly rank: number;
  readonly tone: PluginGroupTone;
}

/** The source types as group labels name them. A Record, so a new provider
 *  type fails tsc here until it has one. */
const GROUP_SOURCE_NAMES: Readonly<Record<ProviderType, string>> = {
  aws: 'AWS',
  gcp: 'Google Cloud',
  focus: 'Azure and other FOCUS files',
};

/** The source types in the order groups name them, and tied groups are
 *  listed in: the source registry's order. */
function sourceOrder(capabilities: Readonly<Record<ProviderType, ReadonlySet<Capability>>>): readonly ProviderType[] {
  return PROVIDER_TYPES.filter(type => Object.hasOwn(capabilities, type));
}

export const ALWAYS_ON_GROUP: PluginGroup = { key: 'always', label: 'Always on', rank: 0, tone: 'core' };

/** The group a plugin is listed in: always on, every billing source, or the
 *  sources that can feed it. A source feeds it when it provides every
 *  capability the plugin requires. Throws for a plugin no source can feed:
 *  no group would say anything true of it. `capabilities` is the table of
 *  what each source type provides (the real one unless a test passes its
 *  own). */
export function pluginGroup(
  plugin: PluginManifest,
  capabilities: Readonly<Record<ProviderType, ReadonlySet<Capability>>> = SOURCE_CAPABILITIES,
): PluginGroup {
  if (plugin.alwaysOn === true) return ALWAYS_ON_GROUP;
  const types = sourceOrder(capabilities);
  const needs = plugin.requires?.capabilities ?? [];
  const fed = types.filter(type => needs.every(capability => capabilities[type].has(capability)));
  if (fed.length === 0) throw new Error(`No billing source can feed the plugin '${plugin.id}': no group would say anything true of it`);
  if (fed.length === types.length) return { key: 'all', label: 'Every billing source', rank: 1, tone: 'all' };
  const names = fed.map(type => GROUP_SOURCE_NAMES[type]);
  const [only] = fed;
  return {
    key: fed.join('+'),
    label: only !== undefined && fed.length === 1 ? `${GROUP_SOURCE_NAMES[only]} only` : names.join(', '),
    rank: 1 + types.length - fed.length,
    tone: only !== undefined && fed.length === 1 ? `source-${only}` : 'vendors',
  };
}

/** A group with the plugins listed in it. */
export interface PluginGroupEntry {
  readonly group: PluginGroup;
  readonly ids: readonly PluginId[];
}

/** Items in their groups: the groups by rank, ties in the order of the
 *  sources they name (AWS before Google Cloud before FOCUS files), the items
 *  of a group in the order they were given. The site groups its built-in
 *  parts with the plugins through this. */
export function groupByPluginGroup<T extends { readonly group: PluginGroup }>(items: readonly T[]): readonly { readonly group: PluginGroup; readonly items: readonly T[] }[] {
  const groups = new Map<string, { group: PluginGroup; items: T[] }>();
  for (const item of items) {
    const entry = groups.get(item.group.key);
    if (entry === undefined) groups.set(item.group.key, { group: item.group, items: [item] });
    else entry.items.push(item);
  }
  return [...groups.values()].sort((a, b) => a.group.rank - b.group.rank || compareSources(a.group.key, b.group.key));
}

/** Two groups of one rank, by the first source type they differ on. */
function compareSources(a: string, b: string): number {
  const order: readonly string[] = PROVIDER_TYPES;
  const left = a.split('+').map(type => order.indexOf(type));
  const right = b.split('+').map(type => order.indexOf(type));
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return left.length - right.length;
}

/** Every plugin in its group, as Settings › Plugins lists them. */
export function pluginGroups(ids: readonly PluginId[] = PLUGIN_IDS): readonly PluginGroupEntry[] {
  return groupByPluginGroup(ids.map(id => ({ id, group: pluginGroup(PLUGINS[id]) })))
    .map(({ group, items }) => ({ group, ids: items.map(item => item.id) }));
}
