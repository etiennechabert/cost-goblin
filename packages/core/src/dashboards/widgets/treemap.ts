import type { DimensionId } from '../../types/branded.js';
import type { WidgetBase } from '../../types/views.js';
import { parseDimension, type WidgetSpecDefinition } from '../widget-spec.js';

export type TreemapWidgetSpec = WidgetBase & {
  readonly type: 'treemap';
  readonly groupBy: DimensionId;
  readonly drillTo?: DimensionId | undefined;
};

export const treemapWidgetSpec: WidgetSpecDefinition<TreemapWidgetSpec> = {
  type: 'treemap',
  plugin: 'dashboards',
  validate: (raw, ctx, base) => {
    const groupBy = parseDimension(raw, 'groupBy', ctx);
    const drillTo = raw['drillTo'] === undefined ? undefined : parseDimension(raw, 'drillTo', ctx);
    return { type: 'treemap', ...base, groupBy, ...(drillTo === undefined ? {} : { drillTo }) };
  },
  serialize: spec => ({
    groupBy: spec.groupBy,
    ...(spec.drillTo === undefined ? {} : { drillTo: spec.drillTo }),
  }),
};
