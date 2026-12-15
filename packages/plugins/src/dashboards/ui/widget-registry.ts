import { WIDGET_TYPES, type WidgetType } from '@costgoblin/core/browser';
import { baselineWidget } from '@costgoblin/plugins/baselines/ui';
import { bubbleWidget } from './widgets/bubble.js';
import { heatmapWidget } from './widgets/heatmap.js';
import { lineWidget } from './widgets/line.js';
import { paretoWidget } from './widgets/pareto.js';
import { pieWidget } from './widgets/pie.js';
import { priceVolumeWidget } from './widgets/price-volume.js';
import { stackedBarWidget } from './widgets/stacked-bar.js';
import { summaryWidget } from './widgets/summary.js';
import { tableWidget } from './widgets/table.js';
import { topNBarWidget } from './widgets/top-n-bar.js';
import { treemapWidget } from './widgets/treemap.js';
import { waterfallWidget } from './widgets/waterfall.js';
import { burndownWidget } from '@costgoblin/plugins/forecast/ui';
import type { WidgetDefinition } from '@costgoblin/ui/plugin-kit';

/** Each widget type's definition under its own type. Written as a mapped
 *  type, so a widget type (a `WidgetSpec` arm in core) without a definition,
 *  or a definition under another type's key, fails tsc. */
export type WidgetDefinitions = { readonly [K in WidgetType]: WidgetDefinition<K> };

export type AnyWidgetDefinition = WidgetDefinitions[WidgetType];

/** The Dashboards plugin's widget extension point, UI half. Adding a widget is
 *  its definition file and a line here (plus its spec in core's
 *  `WIDGET_SPECS`). The order is the editor's: its type picker and the
 *  catalog list the types in it. */
export const WIDGETS: WidgetDefinitions = {
  summary: summaryWidget,
  pie: pieWidget,
  stackedBar: stackedBarWidget,
  line: lineWidget,
  topNBar: topNBarWidget,
  treemap: treemapWidget,
  heatmap: heatmapWidget,
  bubble: bubbleWidget,
  table: tableWidget,
  baseline: baselineWidget,
  waterfall: waterfallWidget,
  priceVolume: priceVolumeWidget,
  burndown: burndownWidget,
  pareto: paretoWidget,
};

/** Every widget definition, in the editor's order. */
export const WIDGET_DEFINITIONS: readonly AnyWidgetDefinition[] = Object.values(WIDGETS);

/** Whether `record` has a key for every type core knows (its `WIDGET_TYPES`),
 *  whatever the value: a definition may pick an `undefined` (a widget with no
 *  inspector fields). */
function coversEveryType<R>(record: Partial<Record<WidgetType, R>>): record is Record<WidgetType, R> {
  return WIDGET_TYPES.every(t => Object.hasOwn(record, t));
}

/** A record of one value per widget type, taken from its definition. */
export function byWidgetType<R>(pick: (definition: AnyWidgetDefinition) => R): Readonly<Record<WidgetType, R>> {
  const record: Partial<Record<WidgetType, R>> = {};
  for (const definition of WIDGET_DEFINITIONS) record[definition.type] = pick(definition);
  if (!coversEveryType(record)) throw new Error('A widget type has no definition');
  return record;
}
