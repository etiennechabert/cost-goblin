import { COMMITMENTS_REQUIREMENT } from '../commitments/requirement.js';
import { SAVINGS_REQUIREMENT } from '../savings/requirement.js';
import type { Requirement } from '../sources/capabilities.js';
import type { PluginId } from './ids.js';

/** A plugin, declared once: what the Settings tab shows of it, what it needs
 *  from the workspace's billing source and from other plugins, and whether
 *  the user can turn it off. Its parts (a page, widgets, MCP tools) name it
 *  by `id` in their own registries. */
export interface PluginManifest<Id extends PluginId = PluginId> {
  readonly id: Id;
  readonly label: string;
  /** One line for the Settings tab. */
  readonly description: string;
  /** What it needs from the source. A workspace whose source doesn't provide
   *  it can't turn the plugin on, whatever plugins.yaml says. */
  readonly requires?: Requirement;
  /** Plugins it reads from. It is off while any of them is. */
  readonly dependsOn?: readonly PluginId[];
  /** On in every workspace: the user can't turn it off. */
  readonly alwaysOn?: true;
  /** Its state in a workspace whose plugins.yaml doesn't name it. */
  readonly defaultOn: boolean;
}

/** Each plugin under its own id. Written as a mapped type, so an id without
 *  an entry, or an entry under another plugin's id, fails tsc. */
export type PluginRegistry = { readonly [K in PluginId]: PluginManifest<K> };

export const PLUGINS: PluginRegistry = {
  dashboards: {
    id: 'dashboards',
    label: 'Dashboards',
    description: 'Your dashboards and the widgets on them. The home page, so it is always on.',
    alwaysOn: true,
    defaultOn: true,
  },
  explorer: {
    id: 'explorer',
    label: 'Explorer',
    description: 'Browse the billing line items behind any total, row by row.',
    defaultOn: true,
  },
  trends: {
    id: 'trends',
    label: 'Trends',
    description: 'What grew and what shrank between two periods.',
    defaultOn: true,
  },
  digest: {
    id: 'digest',
    label: 'Digest',
    description: 'A summary of unusual spend after each sync, with a notification.',
    defaultOn: true,
  },
  forecast: {
    id: 'forecast',
    label: 'Forecast',
    description: 'Where this month\'s spend is heading, and the burndown widget.',
    defaultOn: true,
  },
  budgets: {
    id: 'budgets',
    label: 'Budgets',
    description: 'Monthly budgets checked against the month-end forecast.',
    dependsOn: ['forecast'],
    defaultOn: true,
  },
  baselines: {
    id: 'baselines',
    label: 'Baselines',
    description: 'The normal range of a cost, and when it drifts out of it.',
    defaultOn: true,
  },
  tags: {
    id: 'tags',
    label: 'Missing tags',
    description: 'Spend on resources that lack the tags your dimensions read.',
    defaultOn: true,
  },
  commitments: {
    id: 'commitments',
    label: 'Commitments',
    description: 'Savings plans and reservations: how much they cover, and what goes unused.',
    requires: COMMITMENTS_REQUIREMENT,
    defaultOn: true,
  },
  findings: {
    id: 'findings',
    label: 'Savings',
    description: 'Savings recommendations from AWS Cost Optimization Hub.',
    requires: SAVINGS_REQUIREMENT,
    defaultOn: true,
  },
  'ai-assistant': {
    id: 'ai-assistant',
    label: 'AI assistant',
    description: 'A local MCP server that lets an AI assistant read your costs.',
    defaultOn: false,
  },
  sharing: {
    id: 'sharing',
    label: 'Sharing',
    description: 'Share this workspace\'s config, or its data on your network.',
    defaultOn: true,
  },
};
