import { TreemapWidget } from './treemap-widget.js';
import { untitled } from '@costgoblin/ui/plugin-kit';
import type { WidgetDefinition } from '@costgoblin/ui/plugin-kit';

export const treemapWidget: WidgetDefinition<'treemap'> = {
  type: 'treemap',
  label: 'Treemap',
  description: 'Hierarchical cells sized by cost.',
  needsGroupBy: true,
  component: TreemapWidget,
  // The drill-down belongs to the chart it was set on: a widget turned into
  // a treemap starts without one.
  defaultSpec: ({ base, groupBy }) => ({ ...base, type: 'treemap', groupBy }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'treemap', groupBy: spec.groupBy, ...(spec.drillTo === undefined ? {} : { drillTo: spec.drillTo }) }),
};
