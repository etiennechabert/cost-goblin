import { ParetoWidget } from './pareto-widget.js';
import { untitled } from '@costgoblin/ui/plugin-kit';
import type { WidgetDefinition } from '@costgoblin/ui/plugin-kit';

export const paretoWidget: WidgetDefinition<'pareto'> = {
  type: 'pareto',
  label: 'Pareto',
  description: 'Spend concentration curve with Gini and 80% cutoff.',
  needsGroupBy: true,
  component: ParetoWidget,
  defaultSpec: ({ base, groupBy }) => ({ ...base, type: 'pareto', groupBy }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'pareto', groupBy: spec.groupBy }),
};
