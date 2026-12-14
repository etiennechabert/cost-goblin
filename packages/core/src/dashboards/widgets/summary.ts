import { ConfigValidationError, assertString } from '../../config/validator.js';
import type { WidgetBase } from '../../types/views.js';
import type { WidgetSpecDefinition } from '../widget-spec.js';

export type SummaryMetric = 'total' | 'delta' | 'topEntity' | 'entityCount';

const SUMMARY_METRICS: readonly SummaryMetric[] = ['total', 'delta', 'topEntity', 'entityCount'];

export type SummaryWidgetSpec = WidgetBase & {
  readonly type: 'summary';
  readonly metric?: SummaryMetric | undefined;
};

function parseMetric(raw: Record<string, unknown>, path: string): SummaryMetric | undefined {
  const value = raw['metric'];
  if (value === undefined) return undefined;
  assertString(value, `${path}.metric`);
  const metric = SUMMARY_METRICS.find(m => m === value);
  if (metric === undefined) {
    throw new ConfigValidationError(`${path}.metric must be one of: ${SUMMARY_METRICS.join(', ')}`);
  }
  return metric;
}

export const summaryWidgetSpec: WidgetSpecDefinition<SummaryWidgetSpec> = {
  type: 'summary',
  plugin: 'dashboards',
  validate: (raw, ctx, base) => {
    const metric = parseMetric(raw, ctx.path);
    return { type: 'summary', ...base, ...(metric === undefined ? {} : { metric }) };
  },
  serialize: spec => (spec.metric === undefined ? {} : { metric: spec.metric }),
};
