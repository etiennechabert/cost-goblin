import type { DimensionId } from '../../types/branded.js';
import type { WidgetBase } from '../../types/views.js';
import { parseDimension, serializeGroupBy, type WidgetSpecDefinition } from '../widget-spec.js';

export type StackedBarWidgetSpec = WidgetBase & {
  readonly type: 'stackedBar';
  readonly groupBy: DimensionId;
};

export const stackedBarWidgetSpec: WidgetSpecDefinition<StackedBarWidgetSpec> = {
  type: 'stackedBar',
  plugin: 'dashboards',
  validate: (raw, ctx, base) => ({ type: 'stackedBar', ...base, groupBy: parseDimension(raw, 'groupBy', ctx) }),
  serialize: serializeGroupBy,
};
