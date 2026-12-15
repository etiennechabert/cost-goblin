import { WaterfallWidget } from './waterfall-widget.js';
import { carriedTopN, untitled } from '@costgoblin/ui/plugin-kit';
import type { WidgetDefinition } from '@costgoblin/ui/plugin-kit';

export const waterfallWidget: WidgetDefinition<'waterfall'> = {
  type: 'waterfall',
  label: 'Waterfall',
  description: 'Period-over-period delta decomposed into drivers.',
  needsGroupBy: true,
  component: WaterfallWidget,
  defaultSpec: ({ base, groupBy, prev }) => ({ ...base, type: 'waterfall', groupBy, topN: carriedTopN(prev, 'waterfall') }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'waterfall', groupBy: spec.groupBy, ...(spec.topN === undefined ? {} : { topN: spec.topN }) }),
};
