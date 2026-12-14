import type { DimensionId } from '../../types/branded.js';
import type { WidgetBase } from '../../types/views.js';
import { parseRankedFields, serializeRankedFields, type WidgetSpecDefinition } from '../widget-spec.js';

export type WaterfallWidgetSpec = WidgetBase & {
  readonly type: 'waterfall';
  readonly groupBy: DimensionId;
  /** Named drivers shown before the remainder is folded into "Other". */
  readonly topN?: number | undefined;
};

export const waterfallWidgetSpec: WidgetSpecDefinition<WaterfallWidgetSpec> = {
  type: 'waterfall',
  plugin: 'dashboards',
  defaultTopN: 8,
  validate: (raw, ctx, base) => ({ type: 'waterfall', ...base, ...parseRankedFields(raw, ctx) }),
  serialize: serializeRankedFields,
};
