import type { DimensionId } from '../../types/branded.js';
import type { WidgetBase } from '../../types/views.js';
import { parseRankedFields, serializeRankedFields, type WidgetSpecDefinition } from '../widget-spec.js';

export type PriceVolumeWidgetSpec = WidgetBase & {
  readonly type: 'priceVolume';
  readonly groupBy: DimensionId;
  /** Groups (e.g. services) decomposed before folding the rest. */
  readonly topN?: number | undefined;
};

export const priceVolumeWidgetSpec: WidgetSpecDefinition<PriceVolumeWidgetSpec> = {
  type: 'priceVolume',
  plugin: 'dashboards',
  defaultTopN: 6,
  validate: (raw, ctx, base) => ({ type: 'priceVolume', ...base, ...parseRankedFields(raw, ctx) }),
  serialize: serializeRankedFields,
};
