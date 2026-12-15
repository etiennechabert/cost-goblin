import type { WidgetSpecOf } from '@costgoblin/core/browser';
import { PieWidget } from './pie-widget.js';
import { untitled } from '@costgoblin/ui/plugin-kit';
import type { WidgetDefinition, WidgetFieldsProps } from '@costgoblin/ui/plugin-kit';

function PieFields({ widget, onChange }: WidgetFieldsProps<WidgetSpecOf<'pie'>>) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-text-muted shrink-0 w-14" id={`legend-toggle-${widget.id}`}>Legend</span>
      <button
        type="button"
        aria-labelledby={`legend-toggle-${widget.id}`}
        onClick={() => { onChange({ ...widget, showLegend: widget.showLegend === false ? undefined : false }); }}
        className={[
          'relative h-5 w-9 rounded-full transition-colors',
          widget.showLegend === false ? 'bg-bg-tertiary' : 'bg-accent',
        ].join(' ')}
      >
        <span className={[
          'absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform',
          widget.showLegend === false ? 'translate-x-0' : 'translate-x-4',
        ].join(' ')} />
      </button>
    </div>
  );
}

export const pieWidget: WidgetDefinition<'pie'> = {
  type: 'pie',
  label: 'Pie',
  description: 'Donut breakdown by dimension.',
  needsGroupBy: true,
  component: PieWidget,
  defaultSpec: ({ base, groupBy }) => ({ ...base, type: 'pie', groupBy }),
  // A legend left at its default (shown) is dropped with the title.
  withoutTitle: spec => ({ ...untitled(spec), type: 'pie', groupBy: spec.groupBy, ...(spec.showLegend === false ? { showLegend: false } : {}) }),
  InspectorFields: PieFields,
};
