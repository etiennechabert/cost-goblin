import type { WidgetBase } from '../../types/views.js';
import { parseOptionalNumber, type WidgetSpecDefinition } from '../widget-spec.js';

/** Cumulative spend against the previous period, with the forecast to the
 *  period's end. */
export type BurndownWidgetSpec = WidgetBase & {
  readonly type: 'burndown';
  /** Optional spend ceiling drawn as a reference line ($ for the period). */
  readonly budget?: number | undefined;
};

export const burndownWidgetSpec: WidgetSpecDefinition<BurndownWidgetSpec> = {
  type: 'burndown',
  plugin: 'dashboards',
  validate: (raw, ctx, base) => {
    const budget = parseOptionalNumber(raw, 'budget', ctx);
    return { type: 'burndown', ...base, ...(budget === undefined ? {} : { budget }) };
  },
  serialize: spec => (spec.budget === undefined ? {} : { budget: spec.budget }),
};
