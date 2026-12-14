import type { DimensionId } from '../../types/branded.js';
import type { WidgetBase } from '../../types/views.js';
import { parseDimension, serializeGroupBy, type WidgetSpecDefinition } from '../widget-spec.js';

export type ParetoWidgetSpec = WidgetBase & {
  readonly type: 'pareto';
  readonly groupBy: DimensionId;
};

export const paretoWidgetSpec: WidgetSpecDefinition<ParetoWidgetSpec> = {
  type: 'pareto',
  plugin: 'dashboards',
  validate: (raw, ctx, base) => ({ type: 'pareto', ...base, groupBy: parseDimension(raw, 'groupBy', ctx) }),
  serialize: serializeGroupBy,
};
