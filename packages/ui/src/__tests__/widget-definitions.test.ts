import { describe, expect, it } from 'vitest';
import { asDimensionId, validateViews, resolvePluginStatuses, WIDGET_TYPES, workspaceCapabilities, type WidgetSpec } from '@costgoblin/core/browser';
import type { CapabilityState } from '../plugins/capabilities.js';
import { WIDGET_DEFINITIONS, WIDGETS } from '../plugins/dashboards/widget-registry.js';
import { availableWidgetCatalog, WIDGET_CATALOG, WIDGET_REGISTRY } from '../widgets/registry.js';

// The order the views editor has always listed the types in.
const CATALOG_ORDER = [
  'summary', 'pie', 'stackedBar', 'line', 'topNBar', 'treemap', 'heatmap', 'bubble', 'table', 'baseline',
  'waterfall', 'priceVolume', 'burndown', 'pareto',
];

const PREV: WidgetSpec = { id: 'w', type: 'summary', size: 'medium', title: 'Mine' };

describe('widget definitions', () => {
  it('give every widget type both halves, each under its own type', () => {
    expect(Object.keys(WIDGETS)).toEqual([...WIDGET_TYPES]);
    for (const [type, definition] of Object.entries(WIDGETS)) expect(definition.type).toBe(type);
    expect(Object.keys(WIDGET_REGISTRY).sort()).toEqual([...WIDGET_TYPES].sort());
  });

  it('keep the catalog in its order', () => {
    expect(WIDGET_CATALOG.map(c => c.type)).toEqual(CATALOG_ORDER);
    expect(WIDGET_TYPES).toEqual(CATALOG_ORDER);
  });

  // What the editor puts on a dashboard when a type is picked must save: a
  // UI half whose default the core half rejects would fail the Views save.
  it.each(WIDGET_DEFINITIONS.map(d => ({ type: d.type, definition: d })))('$type: the default spec saves and has a group-by exactly when the editor asks for one', ({ definition }) => {
    const spec = definition.defaultSpec({ base: { id: 'w', size: 'medium' }, prev: PREV, groupBy: asDimensionId('region') });
    expect('groupBy' in spec).toBe(definition.needsGroupBy);
    const config = validateViews({ views: [{ id: 'v', name: 'V', rows: [{ widgets: [spec] }] }] });
    expect(config.views[0]?.rows[0]?.widgets[0]).toStrictEqual(spec);
  });
});

describe('availableWidgetCatalog', () => {
  const ready = (...types: Parameters<typeof workspaceCapabilities>[0]): CapabilityState =>
    ({ status: 'ready', capabilities: workspaceCapabilities(types), sourceNames: types.map(String), plugins: null });
  const LOADING: CapabilityState = { status: 'loading' };

  it('leaves out the widgets of a plugin that is off', () => {
    const capabilities = workspaceCapabilities(['aws']);
    const state: CapabilityState = { status: 'ready', capabilities, sourceNames: ['aws'], plugins: resolvePluginStatuses({ baselines: false }, capabilities) };
    expect(availableWidgetCatalog(state).map(c => c.type)).toEqual(WIDGET_CATALOG.map(c => c.type).filter(t => t !== 'baseline'));
  });

  it('offers every widget type today, on every source: none requires anything', () => {
    for (const state of [ready('aws'), ready('gcp'), ready('focus'), LOADING]) {
      expect(availableWidgetCatalog(state)).toEqual(WIDGET_CATALOG);
    }
  });
});
