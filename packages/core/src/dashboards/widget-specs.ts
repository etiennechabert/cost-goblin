import { baselineWidgetSpec } from '../baseline/widget-spec.js';
import { burndownWidgetSpec } from '../forecast/widget-spec.js';
import type { PluginId } from '../plugins/ids.js';
import type { TopNWidgetType, WidgetSpecOf, WidgetType } from '../types/views.js';
import type { WidgetSpecDefinition } from './widget-spec.js';
import { bubbleWidgetSpec } from './widgets/bubble.js';
import { heatmapWidgetSpec } from './widgets/heatmap.js';
import { lineWidgetSpec } from './widgets/line.js';
import { paretoWidgetSpec } from './widgets/pareto.js';
import { pieWidgetSpec } from './widgets/pie.js';
import { priceVolumeWidgetSpec } from './widgets/price-volume.js';
import { stackedBarWidgetSpec } from './widgets/stacked-bar.js';
import { summaryWidgetSpec } from './widgets/summary.js';
import { tableWidgetSpec } from './widgets/table.js';
import { topNBarWidgetSpec } from './widgets/top-n-bar.js';
import { treemapWidgetSpec } from './widgets/treemap.js';
import { waterfallWidgetSpec } from './widgets/waterfall.js';

/** Each widget type's spec definition under its own type. Written as a
 *  mapped type, so a `WidgetSpec` arm without a definition, a definition for
 *  no arm, or one under another type's key fails tsc. */
export type WidgetSpecRegistry = { readonly [K in WidgetType]: WidgetSpecDefinition<WidgetSpecOf<K>> };

/** The Dashboards plugin's widget extension point, core half. Adding a widget
 *  is its spec file (its `WidgetSpec` arm and its definition), a line here and
 *  a line in `WidgetSpec`, plus its UI definition in the ui package. The order
 *  is the one validation errors list the types in. */
export const WIDGET_SPECS: WidgetSpecRegistry = {
  summary: summaryWidgetSpec,
  pie: pieWidgetSpec,
  stackedBar: stackedBarWidgetSpec,
  line: lineWidgetSpec,
  topNBar: topNBarWidgetSpec,
  treemap: treemapWidgetSpec,
  heatmap: heatmapWidgetSpec,
  bubble: bubbleWidgetSpec,
  table: tableWidgetSpec,
  baseline: baselineWidgetSpec,
  waterfall: waterfallWidgetSpec,
  priceVolume: priceVolumeWidgetSpec,
  burndown: burndownWidgetSpec,
  pareto: paretoWidgetSpec,
};

/** Every widget type, in the registry's order. */
export const WIDGET_TYPES: readonly WidgetType[] = Object.values(WIDGET_SPECS).map(d => d.type);

/** The plugin a widget type belongs to. */
export function widgetPlugin(type: WidgetType): PluginId {
  return WIDGET_SPECS[type].plugin;
}

export function isWidgetType(s: string): s is WidgetType {
  return Object.hasOwn(WIDGET_SPECS, s);
}

/** True for the types whose spec has a Top N: their definition gives its
 *  default (see WidgetSpecDefinition). */
function isTopNWidgetType(type: WidgetType): type is TopNWidgetType {
  return WIDGET_SPECS[type].defaultTopN !== undefined;
}

function coversEveryTopNType(defaults: Partial<Record<TopNWidgetType, number>>): defaults is Record<TopNWidgetType, number> {
  return WIDGET_TYPES.filter(isTopNWidgetType).every(t => defaults[t] !== undefined);
}

function collectDefaultTopN(): Readonly<Record<TopNWidgetType, number>> {
  const defaults: Partial<Record<TopNWidgetType, number>> = {};
  for (const type of WIDGET_TYPES) {
    if (isTopNWidgetType(type)) defaults[type] = WIDGET_SPECS[type].defaultTopN;
  }
  if (!coversEveryTopNType(defaults)) throw new Error('A widget type with a Top N has no default Top N');
  return defaults;
}

/** How many entries each ranked widget shows when its spec sets no Top N.
 *  The widgets and the views editor both read it, so what the editor shows is
 *  what the widget draws. */
export const DEFAULT_TOP_N: Readonly<Record<TopNWidgetType, number>> = collectDefaultTopN();

/** The yaml fields of `spec` after the common ones. Generic in the type so
 *  the registry entry it picks takes that type's spec. */
export function serializeWidgetFields<K extends WidgetType>(type: K, spec: WidgetSpecOf<K>): Record<string, unknown> {
  return WIDGET_SPECS[type].serialize(spec);
}
