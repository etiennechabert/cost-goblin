import { useMemo } from 'react';
import type { Dimension, WidgetSpecOf } from '@costgoblin/core/browser';
import { buildAllColumns } from '../../../components/data-table.js';
import { getDimensionId, getDimensionLabel, isTagDimension } from '../../../lib/dimensions.js';
import { DEFAULT_TABLE_COLUMNS, TableWidget } from '../../../widgets/table-widget.js';
import { untitled, type WidgetDefinition, type WidgetFieldsProps } from '../widget-definition.js';

function TableColumnsEditor({
  dimensions,
  enabledColumns,
  onChange,
}: Readonly<{
  dimensions: readonly Dimension[];
  enabledColumns: readonly string[];
  onChange: (next: readonly string[]) => void;
}>) {
  const tagColumns = useMemo(
    () => dimensions.filter(d => isTagDimension(d)).map(d => ({ id: getDimensionId(d), label: getDimensionLabel(d) })),
    [dimensions],
  );

  const allColumns = useMemo(() => buildAllColumns(tagColumns), [tagColumns]);
  const enabledSet = useMemo(() => new Set(enabledColumns), [enabledColumns]);
  const noneEnabled = enabledColumns.length === 0;

  function toggle(key: string) {
    if (enabledSet.has(key)) {
      onChange(enabledColumns.filter(k => k !== key));
    } else {
      onChange([...enabledColumns, key]);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <span className="text-text-muted">Columns</span>
        <span className="flex items-center gap-2 text-[10px]">
          <button
            type="button"
            onClick={() => { onChange(noneEnabled ? allColumns.map(c => c.key) : []); }}
            className="text-text-secondary hover:text-text-primary"
          >
            {noneEnabled ? 'Select all' : 'Deselect all'}
          </button>
          <span className="text-text-muted">·</span>
          <button type="button" onClick={() => { onChange([...DEFAULT_TABLE_COLUMNS]); }} className="text-text-secondary hover:text-text-primary">Reset</button>
        </span>
      </div>
      <div className="rounded border border-border max-h-48 overflow-y-auto">
        {allColumns.map(col => {
          const checked = enabledSet.has(col.key);
          return (
            <div
              key={col.key}
              className="flex items-center gap-1.5 px-2 py-1 text-[11px] select-none hover:bg-bg-tertiary/50"
            >
              <input type="checkbox" className="accent-accent shrink-0" checked={checked} onChange={() => { toggle(col.key); }} />
              <span className={checked ? 'text-text-primary' : 'text-text-muted'}>{col.label}</span>
              {col.dimId !== null && col.dimId.startsWith('tag_') && <span className="text-[9px] text-text-muted uppercase tracking-wider ml-auto">tag</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TableFields({ widget, dimensions, onChange }: WidgetFieldsProps<WidgetSpecOf<'table'>>) {
  return (
    <TableColumnsEditor
      dimensions={dimensions}
      enabledColumns={widget.enabledColumns ?? DEFAULT_TABLE_COLUMNS}
      onChange={(next) => { onChange({ ...widget, enabledColumns: next }); }}
    />
  );
}

export const tableWidget: WidgetDefinition<'table'> = {
  type: 'table',
  label: 'Table',
  description: 'Raw charge rows with dynamic columns.',
  needsGroupBy: false,
  component: TableWidget,
  defaultSpec: ({ base }) => ({ ...base, type: 'table', enabledColumns: [...DEFAULT_TABLE_COLUMNS] }),
  withoutTitle: spec => ({ ...untitled(spec), type: 'table', ...(spec.enabledColumns === undefined ? {} : { enabledColumns: spec.enabledColumns }) }),
  InspectorFields: TableFields,
};
