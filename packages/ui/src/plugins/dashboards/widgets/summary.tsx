import { SummaryWidget } from '../../../widgets/summary-widget.js';
import { untitled, type WidgetDefinition } from '../widget-definition.js';

export const summaryWidget: WidgetDefinition<'summary'> = {
  type: 'summary',
  label: 'Summary',
  description: 'Total cost vs previous period.',
  needsGroupBy: false,
  component: SummaryWidget,
  defaultSpec: ({ base }) => ({ ...base, type: 'summary' }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'summary', ...(spec.metric === undefined ? {} : { metric: spec.metric }) }),
};
