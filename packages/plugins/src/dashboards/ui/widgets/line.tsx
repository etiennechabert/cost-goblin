import { LineWidget } from './line-widget.js';
import { carriedTopN, untitled } from '@costgoblin/ui/plugin-kit';
import type { WidgetDefinition } from '@costgoblin/ui/plugin-kit';

export const lineWidget: WidgetDefinition<'line'> = {
  type: 'line',
  label: 'Line',
  description: 'Multi-series cost trend.',
  needsGroupBy: true,
  component: LineWidget,
  defaultSpec: ({ base, groupBy, prev }) => ({ ...base, type: 'line', groupBy, topN: carriedTopN(prev, 'line') }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'line', groupBy: spec.groupBy, ...(spec.topN === undefined ? {} : { topN: spec.topN }) }),
};
