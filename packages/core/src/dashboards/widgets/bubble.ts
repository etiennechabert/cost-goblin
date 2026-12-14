import { ConfigValidationError } from '../../config/validator.js';
import type { DimensionId } from '../../types/branded.js';
import type { WidgetBase } from '../../types/views.js';
import { parseDimension, parseOptionalNumber, type WidgetSpecDefinition } from '../widget-spec.js';

export type BubbleWidgetSpec = WidgetBase & {
  readonly type: 'bubble';
  readonly groupBy: DimensionId;
  /** `'linear'` selects `scaleLinear`. A number is the symlog
   *  "linearization constant" — defaults to 10 when unset. */
  readonly logScale?: number | 'linear' | undefined;
  /** Minimum absolute $ delta for a group to appear. Defaults to 0. */
  readonly deltaThreshold?: number | undefined;
  /** Minimum absolute % change for a group to appear. Defaults to 0. */
  readonly percentThreshold?: number | undefined;
};

function parseLogScale(raw: Record<string, unknown>, path: string): number | 'linear' | undefined {
  const rawLog: unknown = raw['logScale'];
  if (rawLog === 'linear') return 'linear';
  if (typeof rawLog === 'number') return rawLog;
  if (rawLog !== undefined) {
    throw new ConfigValidationError(`${path}.logScale must be a number or 'linear'`);
  }
  return undefined;
}

export const bubbleWidgetSpec: WidgetSpecDefinition<BubbleWidgetSpec> = {
  type: 'bubble',
  plugin: 'dashboards',
  validate: (raw, ctx, base) => {
    const groupBy = parseDimension(raw, 'groupBy', ctx);
    const logScale = parseLogScale(raw, ctx.path);
    const deltaThreshold = parseOptionalNumber(raw, 'deltaThreshold', ctx);
    const percentThreshold = parseOptionalNumber(raw, 'percentThreshold', ctx);
    return {
      type: 'bubble', ...base, groupBy,
      ...(logScale === undefined ? {} : { logScale }),
      ...(deltaThreshold === undefined ? {} : { deltaThreshold }),
      ...(percentThreshold === undefined ? {} : { percentThreshold }),
    };
  },
  serialize: spec => ({
    groupBy: spec.groupBy,
    ...(spec.logScale === undefined ? {} : { logScale: spec.logScale }),
    ...(spec.deltaThreshold === undefined ? {} : { deltaThreshold: spec.deltaThreshold }),
    ...(spec.percentThreshold === undefined ? {} : { percentThreshold: spec.percentThreshold }),
  }),
};
