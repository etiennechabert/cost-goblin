import { HeatmapWidget } from './heatmap-widget.js';
import { carriedTopN, untitled } from '@costgoblin/ui/plugin-kit';
import type { WidgetDefinition } from '@costgoblin/ui/plugin-kit';

export const heatmapWidget: WidgetDefinition<'heatmap'> = {
  type: 'heatmap',
  label: 'Heatmap',
  description: 'Dimension × date density.',
  needsGroupBy: true,
  component: HeatmapWidget,
  defaultSpec: ({ base, groupBy, prev }) => ({ ...base, type: 'heatmap', groupBy, topN: carriedTopN(prev, 'heatmap') }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'heatmap', groupBy: spec.groupBy, ...(spec.topN === undefined ? {} : { topN: spec.topN }) }),
};
