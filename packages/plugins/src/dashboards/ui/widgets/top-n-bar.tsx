import { TopNBarWidget } from './top-n-bar-widget.js';
import { carriedTopN, untitled } from '@costgoblin/ui/plugin-kit';
import type { WidgetDefinition } from '@costgoblin/ui/plugin-kit';

export const topNBarWidget: WidgetDefinition<'topNBar'> = {
  type: 'topNBar',
  label: 'Top-N bar',
  description: 'Ranked horizontal bars.',
  needsGroupBy: true,
  component: TopNBarWidget,
  defaultSpec: ({ base, groupBy, prev }) => ({ ...base, type: 'topNBar', groupBy, topN: carriedTopN(prev, 'topNBar') }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'topNBar', groupBy: spec.groupBy, ...(spec.topN === undefined ? {} : { topN: spec.topN }) }),
};
