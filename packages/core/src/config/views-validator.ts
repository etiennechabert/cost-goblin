import { WIDGET_SPECS, WIDGET_TYPES, isWidgetType } from '../dashboards/widget-specs.js';
import type { InvalidTopNMode, WidgetValidationContext } from '../dashboards/widget-spec.js';
import type {
  ViewSpec,
  ViewsConfig,
  WidgetBase,
  WidgetSize,
  WidgetSpec,
  WidgetType,
} from '../types/views.js';
import {
  ConfigValidationError,
  assertArray,
  assertObject,
  assertString,
} from './validator.js';

export type { InvalidTopNMode } from '../dashboards/widget-spec.js';

/** Every widget type the app renders, in the widget registry's order.
 *  Exported so the e2e widget-growth matrix (e2e/stress.test.ts) covers each
 *  one, including future ones. */
export { WIDGET_TYPES };

const WIDGET_SIZES: readonly WidgetSize[] = ['small', 'medium', 'large', 'full'];

function isWidgetSize(s: string): s is WidgetSize {
  return (WIDGET_SIZES as readonly string[]).includes(s);
}

function parseWidgetBase(raw: Record<string, unknown>, ctx: string): { readonly type: WidgetType; readonly base: WidgetBase } {
  assertString(raw['id'], `${ctx}.id`);
  const type = raw['type'];
  assertString(type, `${ctx}.type`);
  if (!isWidgetType(type)) {
    throw new ConfigValidationError(
      `${ctx}.type must be one of: ${WIDGET_TYPES.join(', ')} (got ${type})`,
    );
  }
  assertString(raw['size'], `${ctx}.size`);
  if (!isWidgetSize(raw['size'])) {
    throw new ConfigValidationError(
      `${ctx}.size must be one of: ${WIDGET_SIZES.join(', ')} (got ${raw['size']})`,
    );
  }
  const title = raw['title'] === undefined ? undefined : (assertString(raw['title'], `${ctx}.title`), raw['title']);
  return {
    type,
    base: {
      id: raw['id'],
      size: raw['size'],
      ...(title === undefined ? {} : { title }),
    },
  };
}

export interface ValidateViewsOptions {
  readonly invalidTopN?: InvalidTopNMode | undefined;
}

/** A widget's common fields, then its own, read by its type's definition in
 *  the widget registry. */
function validateWidget(raw: unknown, ctx: string, liveDimensionIds: ReadonlySet<string> | undefined, invalidTopN: InvalidTopNMode): WidgetSpec {
  assertObject(raw, ctx);
  const { type, base } = parseWidgetBase(raw, ctx);
  const context: WidgetValidationContext = { path: ctx, liveDimensionIds, invalidTopN };
  return WIDGET_SPECS[type].validate(raw, context, base);
}

function validateView(raw: unknown, ctx: string, liveDimensionIds: ReadonlySet<string> | undefined, invalidTopN: InvalidTopNMode): ViewSpec {
  assertObject(raw, ctx);
  assertString(raw['id'], `${ctx}.id`);
  assertString(raw['name'], `${ctx}.name`);
  assertArray(raw['rows'], `${ctx}.rows`);

  // Lenient: anything but a non-blank string (a bare `description:` parses as
  // null) reads as absent, so the header falls back to its tagline instead of
  // the whole file failing to load over a subtitle.
  const rawDescription = raw['description'];
  const description = typeof rawDescription === 'string' && rawDescription.trim() !== '' ? rawDescription : undefined;
  const icon = raw['icon'] === undefined
    ? undefined
    : (assertString(raw['icon'], `${ctx}.icon`), raw['icon']);
  const builtIn = raw['builtIn'] === true || undefined;

  const rows = raw['rows'].map((rowRaw, i) => {
    assertObject(rowRaw, `${ctx}.rows[${String(i)}]`);
    assertArray(rowRaw['widgets'], `${ctx}.rows[${String(i)}].widgets`);
    const widgets = rowRaw['widgets'].map((w, j) =>
      validateWidget(w, `${ctx}.rows[${String(i)}].widgets[${String(j)}]`, liveDimensionIds, invalidTopN),
    );
    return { widgets };
  });

  const seenIds = new Set<string>();
  for (const row of rows) {
    for (const w of row.widgets) {
      if (seenIds.has(w.id)) {
        throw new ConfigValidationError(`${ctx}: duplicate widget id "${w.id}"`);
      }
      seenIds.add(w.id);
    }
  }

  return {
    id: raw['id'],
    name: raw['name'],
    ...(description === undefined ? {} : { description }),
    ...(icon === undefined ? {} : { icon }),
    ...(builtIn === true ? { builtIn } : {}),
    rows,
  };
}

/** `liveDimensionIds` (when the caller has the current dimensions config in
 *  scope) exempts current dimension ids from the CUR-era renames; see
 *  migrateLegacyDimensionId. Loaders pass `invalidTopN: 'drop'`; see
 *  InvalidTopNMode. */
export function validateViews(raw: unknown, liveDimensionIds?: ReadonlySet<string>, options: ValidateViewsOptions = {}): ViewsConfig {
  assertObject(raw, 'views config');
  assertArray(raw['views'], 'views');
  const invalidTopN = options.invalidTopN ?? 'reject';
  const views = raw['views'].map((v, i) => validateView(v, `views[${String(i)}]`, liveDimensionIds, invalidTopN));
  const seenViewIds = new Set<string>();
  for (const v of views) {
    if (seenViewIds.has(v.id)) {
      throw new ConfigValidationError(`duplicate view id "${v.id}"`);
    }
    seenViewIds.add(v.id);
  }
  return { views };
}
