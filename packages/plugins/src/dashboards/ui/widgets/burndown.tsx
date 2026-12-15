import type { WidgetSpecOf } from '@costgoblin/core/browser';
import { BurndownWidget } from './burndown-widget.js';
import { amountLabel, untitled } from '@costgoblin/ui/plugin-kit';
import type { WidgetDefinition, WidgetFieldsProps } from '@costgoblin/ui/plugin-kit';

function BurndownFields({ widget, onChange }: WidgetFieldsProps<WidgetSpecOf<'burndown'>>) {
  return (
    <label className="flex items-center gap-2">
      <span className="text-text-muted shrink-0 min-w-14 whitespace-nowrap">{amountLabel('Budget')}</span>
      <input
        type="number"
        min={0}
        value={widget.budget ?? 0}
        onChange={(e) => {
          const v = Number.parseFloat(e.target.value);
          if (Number.isFinite(v) && v >= 0) onChange({ ...widget, budget: v });
        }}
        placeholder="none"
        className="w-24 bg-transparent border border-border rounded px-2 py-1 text-text-primary"
      />
    </label>
  );
}

/** Cumulative spend against the previous period, with the forecast to its end. */
export const burndownWidget: WidgetDefinition<'burndown'> = {
  type: 'burndown',
  label: 'Burndown',
  description: 'Cumulative spend vs last period, with projection.',
  needsGroupBy: false,
  component: BurndownWidget,
  defaultSpec: ({ base }) => ({ ...base, type: 'burndown' }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'burndown', ...(spec.budget === undefined ? {} : { budget: spec.budget }) }),
  InspectorFields: BurndownFields,
};
