import type { BaselineWidgetSpec } from '../baseline/widget-spec.js';
import type { BubbleWidgetSpec } from '../dashboards/widgets/bubble.js';
import type { BurndownWidgetSpec } from '../dashboards/widgets/burndown.js';
import type { HeatmapWidgetSpec } from '../dashboards/widgets/heatmap.js';
import type { LineWidgetSpec } from '../dashboards/widgets/line.js';
import type { ParetoWidgetSpec } from '../dashboards/widgets/pareto.js';
import type { PieWidgetSpec } from '../dashboards/widgets/pie.js';
import type { PriceVolumeWidgetSpec } from '../dashboards/widgets/price-volume.js';
import type { StackedBarWidgetSpec } from '../dashboards/widgets/stacked-bar.js';
import type { SummaryWidgetSpec } from '../dashboards/widgets/summary.js';
import type { TableWidgetSpec } from '../dashboards/widgets/table.js';
import type { TopNBarWidgetSpec } from '../dashboards/widgets/top-n-bar.js';
import type { TreemapWidgetSpec } from '../dashboards/widgets/treemap.js';
import type { WaterfallWidgetSpec } from '../dashboards/widgets/waterfall.js';

export type { SummaryMetric } from '../dashboards/widgets/summary.js';

export type WidgetSize = 'small' | 'medium' | 'large' | 'full';

/** The fields every widget has, whatever its type. */
export interface WidgetBase {
  readonly id: string;
  readonly title?: string | undefined;
  readonly size: WidgetSize;
}

/** Every dashboard widget's spec. Each arm is declared with its widget's spec
 *  definition (`WidgetSpecDefinition`), and the registry that holds them
 *  (`WIDGET_SPECS`) must have one for every arm. */
export type WidgetSpec =
  | SummaryWidgetSpec
  | PieWidgetSpec
  | StackedBarWidgetSpec
  | LineWidgetSpec
  | TopNBarWidgetSpec
  | TreemapWidgetSpec
  | HeatmapWidgetSpec
  | BubbleWidgetSpec
  | TableWidgetSpec
  | BaselineWidgetSpec
  | WaterfallWidgetSpec
  | PriceVolumeWidgetSpec
  | BurndownWidgetSpec
  | ParetoWidgetSpec;

export type WidgetType = WidgetSpec['type'];

/** The spec of a widget of type `T`. */
export type WidgetSpecOf<T extends WidgetType> = Extract<WidgetSpec, { readonly type: T }>;

/** The widget types with a Top N setting: they rank their entries and show
 *  only the first N. */
export type TopNWidgetType = {
  [T in WidgetType]: 'topN' extends keyof WidgetSpecOf<T> ? T : never;
}[WidgetType];

export type TopNWidgetSpec = WidgetSpecOf<TopNWidgetType>;

export interface ViewRow {
  readonly widgets: readonly WidgetSpec[];
}

export interface ViewSpec {
  readonly id: string;
  readonly name: string;
  /** One line under the dashboard's title saying what it answers. */
  readonly description?: string | undefined;
  readonly icon?: string | undefined;
  /** Built-in seed view. The user can duplicate/clone but not delete. */
  readonly builtIn?: boolean | undefined;
  readonly rows: readonly ViewRow[];
}

export interface ViewsConfig {
  readonly views: readonly ViewSpec[];
}
