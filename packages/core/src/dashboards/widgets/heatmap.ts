import type { DimensionId } from '../../types/branded.js';
import type { WidgetBase } from '../../types/views.js';
import { parseRankedFields, serializeRankedFields, type WidgetSpecDefinition } from '../widget-spec.js';

export type HeatmapWidgetSpec = WidgetBase & {
  readonly type: 'heatmap';
  readonly groupBy: DimensionId;
  readonly topN?: number | undefined;
};

export const heatmapWidgetSpec: WidgetSpecDefinition<HeatmapWidgetSpec> = {
  type: 'heatmap',
  plugin: 'dashboards',
  defaultTopN: 12,
  validate: (raw, ctx, base) => ({ type: 'heatmap', ...base, ...parseRankedFields(raw, ctx) }),
  serialize: serializeRankedFields,
};
