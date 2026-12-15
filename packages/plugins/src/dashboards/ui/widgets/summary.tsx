import { SummaryWidget } from './summary-widget.js';
import { untitled } from '@costgoblin/ui/plugin-kit';
import type { WidgetDefinition } from '@costgoblin/ui/plugin-kit';

export const summaryWidget: WidgetDefinition<'summary'> = {
  type: 'summary',
  label: 'Summary',
  description: 'Total cost vs previous period.',
  needsGroupBy: false,
  component: SummaryWidget,
  defaultSpec: ({ base }) => ({ ...base, type: 'summary' }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'summary', ...(spec.metric === undefined ? {} : { metric: spec.metric }) }),
};
