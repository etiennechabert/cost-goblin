import { WaterfallWidget } from '../../../widgets/waterfall-widget.js';
import { carriedTopN, untitled, type WidgetDefinition } from '../widget-definition.js';

export const waterfallWidget: WidgetDefinition<'waterfall'> = {
  type: 'waterfall',
  label: 'Waterfall',
  description: 'Period-over-period delta decomposed into drivers.',
  needsGroupBy: true,
  component: WaterfallWidget,
  defaultSpec: ({ base, groupBy, prev }) => ({ ...base, type: 'waterfall', groupBy, topN: carriedTopN(prev, 'waterfall') }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'waterfall', groupBy: spec.groupBy, ...(spec.topN === undefined ? {} : { topN: spec.topN }) }),
};
