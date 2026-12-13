import { createElement, type ReactElement } from 'react';
import { asDimensionId, type Dimension, type WidgetSize, type WidgetSpec, type WidgetSpecOf, type WidgetType } from '@costgoblin/core/browser';
import { getDimensionId, getDimensionLabel } from '../lib/dimensions.js';
import { availableWidgetCatalog, WIDGET_CATALOG } from '../widgets/registry.js';
import { isTopNWidget, topNFor } from '../widgets/widget.js';
import { WIDGETS } from '../plugins/dashboards/widget-registry.js';
import { useWorkspaceCapabilities } from '../plugins/capabilities.js';

interface WidgetInspectorProps {
  readonly widget: WidgetSpec;
  readonly dimensions: readonly Dimension[];
  readonly onChange: (next: WidgetSpec) => void;
  readonly onDelete: () => void;
  readonly onMoveLeft?: (() => void) | undefined;
  readonly onMoveRight?: (() => void) | undefined;
}

const SIZES: readonly { value: WidgetSize; label: string }[] = [
  { value: 'small', label: 'S' },
  { value: 'medium', label: 'M' },
  { value: 'large', label: 'L' },
  { value: 'full', label: 'Full' },
];

/** `widget` without its title, as its type's definition writes it. Generic in
 *  the type so the definition it picks takes that type's spec. */
function withoutTitle<K extends WidgetType>(type: K, widget: WidgetSpecOf<K>): WidgetSpec {
  return WIDGETS[type].withoutTitle(widget);
}

/** The settings `widget`'s type alone has, from its definition. */
function typeFields<K extends WidgetType>(
  type: K,
  widget: WidgetSpecOf<K>,
  dimensions: readonly Dimension[],
  onChange: (next: WidgetSpec) => void,
): ReactElement | null {
  const Fields = WIDGETS[type].InspectorFields;
  return Fields === undefined ? null : createElement(Fields, { widget, dimensions, onChange });
}

function defaultSpecForType(type: WidgetType, prev: WidgetSpec, fallbackDim: string): WidgetSpec {
  return WIDGETS[type].defaultSpec({
    base: { id: prev.id, size: prev.size, ...(prev.title === undefined ? {} : { title: prev.title }) },
    prev,
    groupBy: 'groupBy' in prev ? prev.groupBy : asDimensionId(fallbackDim),
  });
}

export function WidgetInspector({
  widget,
  dimensions,
  onChange,
  onDelete,
  onMoveLeft,
  onMoveRight,
}: WidgetInspectorProps) {
  const fallbackDim = dimensions[0] === undefined ? 'service' : getDimensionId(dimensions[0]);
  // The types the workspace's source can serve, and the widget's own type
  // whatever it is: the picker always shows what the widget is.
  const available = availableWidgetCatalog(useWorkspaceCapabilities());
  const typeOptions = available.some(c => c.type === widget.type)
    ? available
    : WIDGET_CATALOG.filter(c => c.type === widget.type || available.includes(c));

  function setSize(size: WidgetSize) {
    onChange({ ...widget, size });
  }

  function setTitle(title: string) {
    if (title === '') {
      onChange(withoutTitle(widget.type, widget));
    } else {
      onChange({ ...widget, title });
    }
  }

  function setType(value: string) {
    const match = WIDGET_CATALOG.find(c => c.type === value);
    if (match === undefined) return;
    onChange(defaultSpecForType(match.type, widget, fallbackDim));
  }

  function setGroupBy(value: string) {
    if (!('groupBy' in widget)) return;
    onChange({ ...widget, groupBy: asDimensionId(value) });
  }

  function setTopN(value: number) {
    if (isTopNWidget(widget)) onChange({ ...widget, topN: value });
  }

  return (
    <div className="rounded-lg border border-border bg-bg-secondary/40 p-3 flex flex-col gap-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <select
          value={widget.type}
          onChange={(e) => { setType(e.target.value); }}
          className="bg-transparent border border-border rounded px-2 py-1 text-text-primary text-xs"
        >
          {typeOptions.map(c => (
            <option key={c.type} value={c.type}>{c.label}</option>
          ))}
        </select>
        <div className="flex items-center gap-0.5">
          {onMoveLeft !== undefined && (
            <button
              type="button"
              onClick={onMoveLeft}
              className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-tertiary/50"
              title="Move left"
              aria-label="Move widget left"
            >
              ←
            </button>
          )}
          {onMoveRight !== undefined && (
            <button
              type="button"
              onClick={onMoveRight}
              className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-tertiary/50"
              title="Move right"
              aria-label="Move widget right"
            >
              →
            </button>
          )}
          <button
            type="button"
            onClick={onDelete}
            className="p-1 rounded text-text-muted hover:text-negative hover:bg-bg-tertiary/50"
            title="Remove widget"
            aria-label="Remove widget"
          >
            ✕
          </button>
        </div>
      </div>

      {WIDGETS[widget.type].needsGroupBy && 'groupBy' in widget && (
        <label className="flex items-center gap-2">
          <span className="text-text-muted shrink-0 w-14">Group by</span>
          <select
            value={widget.groupBy}
            onChange={(e) => { setGroupBy(e.target.value); }}
            className="flex-1 bg-transparent border border-border rounded px-2 py-1 text-text-primary"
          >
            {/* A disabled dimension isn't listed; without its own option the
                select would show the first one. The dashboard draws such a
                widget on another dimension until it is enabled again. */}
            {!dimensions.some(d => getDimensionId(d) === widget.groupBy) && (
              <option value={widget.groupBy} disabled>
                {widget.groupBy} (not enabled)
              </option>
            )}
            {dimensions.map(d => (
              <option key={getDimensionId(d)} value={getDimensionId(d)}>
                {getDimensionLabel(d)}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="flex items-center gap-2">
        <span className="text-text-muted shrink-0 w-14">Size</span>
        <div className="flex items-center gap-0.5 rounded border border-border p-0.5">
          {SIZES.map(s => (
            <button
              key={s.value}
              type="button"
              onClick={() => { setSize(s.value); }}
              className={[
                'px-2 py-0.5 rounded text-[11px]',
                widget.size === s.value ? 'bg-bg-tertiary text-text-primary' : 'text-text-secondary hover:text-text-primary',
              ].join(' ')}
            >
              {s.label}
            </button>
          ))}
        </div>
      </label>

      <label className="flex items-center gap-2">
        <span className="text-text-muted shrink-0 w-14">Title</span>
        <input
          type="text"
          value={widget.title ?? ''}
          onChange={(e) => { setTitle(e.target.value); }}
          placeholder="Auto"
          className="flex-1 bg-transparent border border-border rounded px-2 py-1 text-text-primary"
        />
      </label>

      {typeFields(widget.type, widget, dimensions, onChange)}

      {isTopNWidget(widget) && (
        <label className="flex items-center gap-2">
          <span className="text-text-muted shrink-0 w-14">Top N</span>
          <input
            type="number"
            min={1}
            max={100}
            value={topNFor(widget, widget.type)}
            onChange={(e) => {
              const v = Number.parseInt(e.target.value, 10);
              if (Number.isFinite(v) && v > 0) setTopN(v);
            }}
            className="w-20 bg-transparent border border-border rounded px-2 py-1 text-text-primary"
          />
        </label>
      )}

    </div>
  );
}
