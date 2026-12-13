import type { ComponentType } from 'react';
import type { Dimension, DimensionId, Requirement, TopNWidgetType, WidgetBase, WidgetSpec, WidgetSpecOf, WidgetType } from '@costgoblin/core/browser';
import { DEFAULT_TOP_N, isTopNWidget, type WidgetComponent } from '../../widgets/widget.js';

/** What the views editor gives a widget's own settings: the widget, the
 *  dimensions it may pick from, and where to send the changed widget. */
export interface WidgetFieldsProps<S extends WidgetSpec> {
  readonly widget: S;
  readonly dimensions: readonly Dimension[];
  readonly onChange: (next: S) => void;
}

/** What a widget whose type the user changes carries over to the new type. */
export interface DefaultSpecContext {
  /** The widget's id, size and title. */
  readonly base: WidgetBase;
  /** The widget as it was, before its type changed. */
  readonly prev: WidgetSpec;
  /** Its group-by when it had one, else the first dimension on offer. */
  readonly groupBy: DimensionId;
}

/** The UI half of a dashboard widget (the core half is its
 *  `WidgetSpecDefinition`): how the dashboard draws it and how the views
 *  editor offers and edits it. The Dashboards plugin owns the registry
 *  (`WIDGETS`); each widget, whichever plugin it comes from, adds one
 *  definition to it. */
export interface WidgetDefinition<K extends WidgetType> {
  readonly type: K;
  /** The editor's name for the type: its type picker lists it. */
  readonly label: string;
  readonly description: string;
  /** Whether the editor shows a group-by picker: true exactly when the spec
   *  has a `groupBy`. */
  readonly needsGroupBy: 'groupBy' extends keyof WidgetSpecOf<K> ? true : false;
  readonly component: WidgetComponent;
  /** What the widget needs from the workspace's billing source. A workspace
   *  without it doesn't offer the type in the editor, and a dashboard that
   *  already holds one shows a small notice with the reason in its place. */
  readonly requires?: Requirement;
  /** The widget a user gets on picking this type in the editor. A ranked
   *  widget starts at the Top N it had, else at its type's default. */
  readonly defaultSpec: (ctx: DefaultSpecContext) => WidgetSpecOf<K>;
  /** The widget once the user clears its title. A setting left at its
   *  default may go too. */
  readonly withoutTitle: (spec: WidgetSpecOf<K>) => WidgetSpecOf<K>;
  /** The settings the editor shows for this type alone, under the title.
   *  The group-by picker, size, title and Top N are the editor's own. */
  readonly InspectorFields?: ComponentType<WidgetFieldsProps<WidgetSpecOf<K>>> | undefined;
}

/** The Top N a widget changing type to `type` starts at: the one it had,
 *  else the type's default. */
export function carriedTopN(prev: WidgetSpec, type: TopNWidgetType): number {
  return (isTopNWidget(prev) ? prev.topN : undefined) ?? DEFAULT_TOP_N[type];
}

/** The fields every widget keeps when its title is cleared. */
export function untitled(spec: WidgetSpec): { readonly id: string; readonly size: WidgetSpec['size'] } {
  return { id: spec.id, size: spec.size };
}
