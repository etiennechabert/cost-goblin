import { TopNBarWidget } from '../../../widgets/top-n-bar-widget.js';
import { carriedTopN, untitled, type WidgetDefinition } from '../widget-definition.js';

export const topNBarWidget: WidgetDefinition<'topNBar'> = {
  type: 'topNBar',
  label: 'Top-N bar',
  description: 'Ranked horizontal bars.',
  needsGroupBy: true,
  component: TopNBarWidget,
  defaultSpec: ({ base, groupBy, prev }) => ({ ...base, type: 'topNBar', groupBy, topN: carriedTopN(prev, 'topNBar') }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'topNBar', groupBy: spec.groupBy, ...(spec.topN === undefined ? {} : { topN: spec.topN }) }),
};
