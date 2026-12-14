import { migrateLegacyDimensionId } from '../../config/legacy-renames.js';
import { assertArray, assertString } from '../../config/validator.js';
import type { WidgetBase } from '../../types/views.js';
import type { WidgetSpecDefinition } from '../widget-spec.js';

export type TableWidgetSpec = WidgetBase & {
  readonly type: 'table';
  readonly enabledColumns?: readonly string[] | undefined;
};

export const tableWidgetSpec: WidgetSpecDefinition<TableWidgetSpec> = {
  type: 'table',
  plugin: 'dashboards',
  validate: (raw, ctx, base) => {
    const rawColumns = raw['enabledColumns'];
    if (rawColumns === undefined) return { type: 'table', ...base };
    assertArray(rawColumns, `${ctx.path}.enabledColumns`);
    const enabledColumns = rawColumns.map((c, i) => {
      assertString(c, `${ctx.path}.enabledColumns[${String(i)}]`);
      return migrateLegacyDimensionId(c, ctx.liveDimensionIds);
    });
    return { type: 'table', ...base, enabledColumns };
  },
  serialize: spec => (spec.enabledColumns === undefined ? {} : { enabledColumns: [...spec.enabledColumns] }),
};
