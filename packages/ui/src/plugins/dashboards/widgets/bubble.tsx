import type { WidgetSpecOf } from '@costgoblin/core/browser';
import { amountLabel } from '../../../components/format.js';
import { BubbleWidget } from '../../../widgets/bubble-widget.js';
import { untitled, type WidgetDefinition, type WidgetFieldsProps } from '../widget-definition.js';

interface ScaleOption {
  readonly value: number | 'linear';
  readonly label: string;
}

const SCALE_OPTIONS: readonly ScaleOption[] = [
  { value: 'linear', label: 'Linear' },
  { value: 2, label: 'Log 2' },
  { value: 10, label: 'Log 10' },
];

function BubbleFields({ widget, onChange }: WidgetFieldsProps<WidgetSpecOf<'bubble'>>) {
  const current: number | 'linear' = widget.logScale ?? 10;
  return (
    <>
      <label className="flex items-center gap-2">
        <span className="text-text-muted shrink-0 w-14">Scale</span>
        <div className="flex items-center gap-0.5 rounded border border-border p-0.5">
          {SCALE_OPTIONS.map(o => (
            <button
              key={String(o.value)}
              type="button"
              onClick={() => { onChange({ ...widget, logScale: o.value }); }}
              className={[
                'px-2 py-0.5 rounded text-[11px]',
                current === o.value ? 'bg-bg-tertiary text-text-primary' : 'text-text-secondary hover:text-text-primary',
              ].join(' ')}
            >
              {o.label}
            </button>
          ))}
        </div>
      </label>
      <label className="flex items-center gap-2">
        <span className="text-text-muted shrink-0 min-w-14 whitespace-nowrap">{amountLabel('Min', 'Min amount')}</span>
        <input
          type="number"
          min={0}
          value={widget.deltaThreshold ?? 0}
          onChange={(e) => {
            const v = Number.parseFloat(e.target.value);
            if (Number.isFinite(v) && v >= 0) onChange({ ...widget, deltaThreshold: v });
          }}
          className="w-20 bg-transparent border border-border rounded px-2 py-1 text-text-primary"
        />
      </label>
      <label className="flex items-center gap-2">
        <span className="text-text-muted shrink-0 w-14">Min %</span>
        <input
          type="number"
          min={0}
          value={widget.percentThreshold ?? 0}
          onChange={(e) => {
            const v = Number.parseFloat(e.target.value);
            if (Number.isFinite(v) && v >= 0) onChange({ ...widget, percentThreshold: v });
          }}
          className="w-20 bg-transparent border border-border rounded px-2 py-1 text-text-primary"
        />
      </label>
    </>
  );
}

export const bubbleWidget: WidgetDefinition<'bubble'> = {
  type: 'bubble',
  label: 'Bubble (trends)',
  description: 'Period-over-period scatter.',
  needsGroupBy: true,
  component: BubbleWidget,
  // The log scale carries over (from an earlier bubble); the thresholds start
  // at their defaults.
  defaultSpec: ({ base, groupBy, prev }) => ({
    ...base, type: 'bubble', groupBy,
    ...('logScale' in prev && prev.logScale !== undefined ? { logScale: prev.logScale } : {}),
  }),
  withoutTitle: spec => ({
    ...untitled(spec), type: 'bubble', groupBy: spec.groupBy,
    ...(spec.logScale === undefined ? {} : { logScale: spec.logScale }),
    ...(spec.deltaThreshold === undefined ? {} : { deltaThreshold: spec.deltaThreshold }),
    ...(spec.percentThreshold === undefined ? {} : { percentThreshold: spec.percentThreshold }),
  }),
  InspectorFields: BubbleFields,
};
