import type { PluginId } from '../plugins/ids.js';
import { logger } from '../logger/logger.js';
import { asDimensionId, type DimensionId } from '../types/branded.js';
import type { WidgetBase } from '../types/views.js';
import { migrateLegacyDimensionId } from '../config/legacy-renames.js';
import { ConfigValidationError, assertNumber, assertString } from '../config/validator.js';

/** How `validateViews` treats a `topN` that is a number but not a positive
 *  integer: 0 draws an empty "Top 0", a negative drops the last entries
 *  (`slice(0, -3)`) and a fraction is truncated. Earlier builds accepted any
 *  number, so views.yaml files and config bundles can hold one:
 *  - `'reject'` (the default: saving the Views editor's config, importing a
 *    pasted view) throws, so a saved views.yaml only holds positive integers;
 *  - `'drop'` (loading views.yaml or a config bundle) keeps the file loadable:
 *    the value is ignored, with a warning, and the widget shows its default.
 *  A `topN` that isn't a number fails in both modes, as it always has. */
export type InvalidTopNMode = 'drop' | 'reject';

/** What a widget's validation needs beyond its own YAML object. */
export interface WidgetValidationContext {
  /** Where the widget sits in views.yaml (`views[0].rows[1].widgets[2]`).
   *  Every error message starts with it. */
  readonly path: string;
  /** The current dimension ids, when the caller has them: they are exempt
   *  from the CUR-era renames (see migrateLegacyDimensionId). */
  readonly liveDimensionIds: ReadonlySet<string> | undefined;
  readonly invalidTopN: InvalidTopNMode;
}

/** A spec arm of `WidgetSpec`: the common fields and its own `type`. */
type WidgetSpecArm = WidgetBase & { readonly type: string };

/** The core half of a dashboard widget: how its spec is read from views.yaml
 *  and written back. The Dashboards plugin owns the registry (`WIDGET_SPECS`);
 *  each widget, whichever plugin it comes from, adds one definition to it.
 *
 *  A widget with a Top N (a `topN` field in its spec) also says how many
 *  entries it shows when the spec sets none: the widgets and the views editor
 *  both read that default, through `DEFAULT_TOP_N`. */
export type WidgetSpecDefinition<T extends WidgetSpecArm> = {
  readonly type: T['type'];
  /** The plugin the widget belongs to: the views editor offers it only while
   *  that plugin is on. Dashboards' own widgets name 'dashboards'. */
  readonly plugin: PluginId;
  /** Reads the widget's own fields. `parseWidgetBase` has already read and
   *  checked `id`, `type`, `size` and `title` into `base`. Error messages
   *  surface to users and tests pin them. */
  readonly validate: (raw: Record<string, unknown>, ctx: WidgetValidationContext, base: WidgetBase) => T;
  /** The widget's own fields for views.yaml, in a stable order. They follow
   *  the common `id`, `type`, `size` and `title`, which `widgetToYaml`
   *  writes. A field left unset is left out, so the file round-trips. */
  readonly serialize: (spec: T) => Record<string, unknown>;
} & ('topN' extends keyof T ? { readonly defaultTopN: number } : { readonly defaultTopN?: never });

/** A dimension a widget is drawn by (`groupBy`, a treemap's `drillTo`), with
 *  a retired dimension id moved to the one that replaced it. */
export function parseDimension(raw: Record<string, unknown>, key: string, ctx: WidgetValidationContext): DimensionId {
  const value = raw[key];
  assertString(value, `${ctx.path}.${key}`);
  return asDimensionId(migrateLegacyDimensionId(value, ctx.liveDimensionIds));
}

export function parseOptionalNumber(raw: Record<string, unknown>, key: string, ctx: WidgetValidationContext): number | undefined {
  const value = raw[key];
  if (value === undefined) return undefined;
  assertNumber(value, `${ctx.path}.${key}`);
  return value;
}

/** A widget's Top N, read under the caller's InvalidTopNMode. */
export function parseTopN(raw: Record<string, unknown>, ctx: WidgetValidationContext): number | undefined {
  const topN = parseOptionalNumber(raw, 'topN', ctx);
  if (topN === undefined || (Number.isInteger(topN) && topN > 0)) return topN;
  const problem = `${ctx.path}.topN must be a positive integer (got ${String(topN)})`;
  if (ctx.invalidTopN === 'reject') throw new ConfigValidationError(problem);
  logger.warn(`${problem}; ignoring it, so the widget shows its default Top N`);
  return undefined;
}

/** The fields of a chart that ranks the values of one dimension and shows
 *  the first N (line, top-N bar, heatmap, waterfall, price vs volume). */
export interface RankedFields {
  readonly groupBy: DimensionId;
  readonly topN?: number | undefined;
}

export function parseRankedFields(raw: Record<string, unknown>, ctx: WidgetValidationContext): RankedFields {
  const groupBy = parseDimension(raw, 'groupBy', ctx);
  const topN = parseTopN(raw, ctx);
  return { groupBy, ...(topN === undefined ? {} : { topN }) };
}

export function serializeRankedFields(spec: RankedFields): Record<string, unknown> {
  return { groupBy: spec.groupBy, ...(spec.topN === undefined ? {} : { topN: spec.topN }) };
}

/** The field of a chart drawn by one dimension and nothing else to set. */
export function serializeGroupBy(spec: { readonly groupBy: DimensionId }): Record<string, unknown> {
  return { groupBy: spec.groupBy };
}
