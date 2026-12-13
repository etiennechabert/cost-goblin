import { BaselineWidget } from '../../widgets/baseline-widget.js';
import { carriedTopN, untitled, type WidgetDefinition } from '../dashboards/widget-definition.js';

/** The Baselines plugin's widget on the Dashboards plugin's extension point. */
export const baselineWidget: WidgetDefinition<'baseline'> = {
  type: 'baseline',
  label: 'Baselines',
  description: 'Top scopes by potential savings, with drift band.',
  needsGroupBy: false,
  component: BaselineWidget,
  defaultSpec: ({ base, prev }) => ({ ...base, type: 'baseline', topN: carriedTopN(prev, 'baseline') }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'baseline', ...(spec.topN === undefined ? {} : { topN: spec.topN }) }),
};
