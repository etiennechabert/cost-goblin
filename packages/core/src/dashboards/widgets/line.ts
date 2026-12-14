import type { DimensionId } from '../../types/branded.js';
import type { WidgetBase } from '../../types/views.js';
import { parseRankedFields, serializeRankedFields, type WidgetSpecDefinition } from '../widget-spec.js';

export type LineWidgetSpec = WidgetBase & {
  readonly type: 'line';
  readonly groupBy: DimensionId;
  readonly topN?: number | undefined;
};

export const lineWidgetSpec: WidgetSpecDefinition<LineWidgetSpec> = {
  type: 'line',
  plugin: 'dashboards',
  defaultTopN: 6,
  validate: (raw, ctx, base) => ({ type: 'line', ...base, ...parseRankedFields(raw, ctx) }),
  serialize: serializeRankedFields,
};
