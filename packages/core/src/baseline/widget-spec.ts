import { parseTopN, type WidgetSpecDefinition } from '../dashboards/widget-spec.js';
import type { WidgetBase } from '../types/views.js';

/** The Baselines plugin's dashboard widget: the scopes with the most potential
 *  savings, each with its drift band. */
export type BaselineWidgetSpec = WidgetBase & {
  readonly type: 'baseline';
  /** Max baselines to show, ranked by potential savings. */
  readonly topN?: number | undefined;
};

export const baselineWidgetSpec: WidgetSpecDefinition<BaselineWidgetSpec> = {
  type: 'baseline',
  plugin: 'baselines',
  defaultTopN: 8,
  validate: (raw, ctx, base) => {
    const topN = parseTopN(raw, ctx);
    return { type: 'baseline', ...base, ...(topN === undefined ? {} : { topN }) };
  },
  serialize: spec => (spec.topN === undefined ? {} : { topN: spec.topN }),
};
