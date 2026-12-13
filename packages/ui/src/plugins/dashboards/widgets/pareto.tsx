import { ParetoWidget } from '../../../widgets/pareto-widget.js';
import { untitled, type WidgetDefinition } from '../widget-definition.js';

export const paretoWidget: WidgetDefinition<'pareto'> = {
  type: 'pareto',
  label: 'Pareto',
  description: 'Spend concentration curve with Gini and 80% cutoff.',
  needsGroupBy: true,
  component: ParetoWidget,
  defaultSpec: ({ base, groupBy }) => ({ ...base, type: 'pareto', groupBy }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'pareto', groupBy: spec.groupBy }),
};
