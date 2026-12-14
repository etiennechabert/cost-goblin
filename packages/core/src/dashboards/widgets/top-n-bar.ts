import type { DimensionId } from '../../types/branded.js';
import type { WidgetBase } from '../../types/views.js';
import { parseRankedFields, serializeRankedFields, type WidgetSpecDefinition } from '../widget-spec.js';

export type TopNBarWidgetSpec = WidgetBase & {
  readonly type: 'topNBar';
  readonly groupBy: DimensionId;
  readonly topN?: number | undefined;
};

export const topNBarWidgetSpec: WidgetSpecDefinition<TopNBarWidgetSpec> = {
  type: 'topNBar',
  plugin: 'dashboards',
  defaultTopN: 12,
  validate: (raw, ctx, base) => ({ type: 'topNBar', ...base, ...parseRankedFields(raw, ctx) }),
  serialize: serializeRankedFields,
};
