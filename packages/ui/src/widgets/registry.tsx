import { widgetPlugin, type Requirement, type WidgetType } from '@costgoblin/core/browser';
import { checkRequirement, isPluginOffered, type CapabilityState } from '../plugins/capabilities.js';
import { byWidgetType, WIDGET_DEFINITIONS } from '../plugins/dashboards/widget-registry.js';
import type { WidgetComponent } from './widget.js';

/** The component that draws each widget type, from its definition. */
export const WIDGET_REGISTRY: Readonly<Record<WidgetType, WidgetComponent>> = byWidgetType(d => d.component);

export interface WidgetCatalogEntry {
  readonly type: WidgetType;
  readonly label: string;
  readonly description: string;
  /** Widgets that have a `groupBy` field — used by the editor to know whether
   *  to show a dimension picker for this type. */
  readonly needsGroupBy: boolean;
  /** What the widget needs from the workspace's source (`WidgetDefinition`). */
  readonly requires?: Requirement | undefined;
}

/** What the views editor offers, in its order, from the definitions. */
export const WIDGET_CATALOG: readonly WidgetCatalogEntry[] = WIDGET_DEFINITIONS.map(d => ({
  type: d.type,
  label: d.label,
  description: d.description,
  needsGroupBy: d.needsGroupBy,
  requires: d.requires,
}));

/** The catalog entries the workspace's sources can serve, from plugins that
 *  are on. While the sources are being read nothing is held back: the editor
 *  lists every type, and the dashboard's notice covers a widget that turns out
 *  unavailable. */
export function availableWidgetCatalog(state: CapabilityState): readonly WidgetCatalogEntry[] {
  return WIDGET_CATALOG.filter(c => isPluginOffered(state, widgetPlugin(c.type)) && checkRequirement(state, c.requires).status !== 'unmet');
}
