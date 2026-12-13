import { serializeWidgetFields } from '../dashboards/widget-specs.js';
import type { ViewSpec, ViewsConfig, WidgetSpec } from '../types/views.js';

/** YAML-ready shape for a single widget: the common fields, then the ones its
 *  type's definition in the widget registry writes. Keeps keys in a stable
 *  order so round-tripping a config doesn't produce noisy diffs. */
export function widgetToYaml(w: WidgetSpec): Record<string, unknown> {
  const base: Record<string, unknown> = { id: w.id, type: w.type, size: w.size };
  if (w.title !== undefined) base['title'] = w.title;
  return { ...base, ...serializeWidgetFields(w.type, w) };
}

export function viewToYaml(v: ViewSpec): Record<string, unknown> {
  const out: Record<string, unknown> = { id: v.id, name: v.name };
  if (v.description !== undefined) out['description'] = v.description;
  if (v.icon !== undefined) out['icon'] = v.icon;
  if (v.builtIn === true) out['builtIn'] = true;
  out['rows'] = v.rows.map(r => ({ widgets: r.widgets.map(widgetToYaml) }));
  return out;
}

export function viewsConfigToYaml(cfg: ViewsConfig): { views: unknown[] } {
  return { views: cfg.views.map(viewToYaml) };
}
