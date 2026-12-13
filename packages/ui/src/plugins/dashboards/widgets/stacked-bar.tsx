import { StackedBarWidget } from '../../../widgets/stacked-bar-widget.js';
import { untitled, type WidgetDefinition } from '../widget-definition.js';

export const stackedBarWidget: WidgetDefinition<'stackedBar'> = {
  type: 'stackedBar',
  label: 'Stacked bar',
  description: 'Daily / weekly cost over time, stacked.',
  needsGroupBy: true,
  component: StackedBarWidget,
  defaultSpec: ({ base, groupBy }) => ({ ...base, type: 'stackedBar', groupBy }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'stackedBar', groupBy: spec.groupBy }),
};
