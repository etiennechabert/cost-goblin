import type { DimensionId } from '../../types/branded.js';
import type { WidgetBase } from '../../types/views.js';
import { parseDimension, type WidgetSpecDefinition } from '../widget-spec.js';

export type PieWidgetSpec = WidgetBase & {
  readonly type: 'pie';
  readonly groupBy: DimensionId;
  readonly showLegend?: boolean | undefined;
};

export const pieWidgetSpec: WidgetSpecDefinition<PieWidgetSpec> = {
  type: 'pie',
  plugin: 'dashboards',
  validate: (raw, ctx, base) => {
    const groupBy = parseDimension(raw, 'groupBy', ctx);
    // A non-boolean is ignored rather than rejected, like a view's `builtIn`:
    // a typo in a display toggle must not fail the whole views.yaml load.
    const rawShowLegend = raw['showLegend'];
    const showLegend = typeof rawShowLegend === 'boolean' ? rawShowLegend : undefined;
    return { type: 'pie', ...base, groupBy, ...(showLegend === undefined ? {} : { showLegend }) };
  },
  serialize: spec => ({
    groupBy: spec.groupBy,
    ...(spec.showLegend === undefined ? {} : { showLegend: spec.showLegend }),
  }),
};
