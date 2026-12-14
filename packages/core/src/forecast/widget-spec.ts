import { parseOptionalNumber, type WidgetSpecDefinition } from '../dashboards/widget-spec.js';
import type { WidgetBase } from '../types/views.js';

/** The Forecast plugin's dashboard widget: cumulative spend against the
 *  previous period, with the projection to the period's end. */
export type BurndownWidgetSpec = WidgetBase & {
  readonly type: 'burndown';
  /** Optional spend ceiling drawn as a reference line ($ for the period). */
  readonly budget?: number | undefined;
};

export const burndownWidgetSpec: WidgetSpecDefinition<BurndownWidgetSpec> = {
  type: 'burndown',
  plugin: 'forecast',
  validate: (raw, ctx, base) => {
    const budget = parseOptionalNumber(raw, 'budget', ctx);
    return { type: 'burndown', ...base, ...(budget === undefined ? {} : { budget }) };
  },
  serialize: spec => (spec.budget === undefined ? {} : { budget: spec.budget }),
};
