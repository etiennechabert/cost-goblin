// What a plugin's UI layer (`packages/plugins/src/<plugin>/ui/`) may use from
// this package, as `@costgoblin/ui/plugin-kit`. Nothing reachable from here
// may import `@costgoblin/plugins`: the page registry imports the plugins'
// pages, so a plugin reaching back into it would be an import cycle
// (`packages/plugins/src/__tests__/import-graph.test.ts`).
export type { PageDefinition } from './plugins/page.js';
export { CoinRainLoader } from './components/coin-rain-loader.js';
export { DataTable } from './components/data-table.js';
export type { TableColumn } from './lib/table-types.js';
export { DateRangePicker } from './components/date-range-picker.js';
export type { Granularity } from './components/date-range-picker.js';
export { amountLabel, formatDollars } from './components/format.js';
export { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover.js';
export { useCostApi } from './hooks/use-cost-api.js';
export { useQuery } from './hooks/use-query.js';
export { useViewDateRange } from './hooks/use-view-date-range.js';
export { getDimensionId, isTagDimension } from './lib/dimensions.js';
export { rollupGate } from './lib/rollup-gate.js';
export { BubbleChart } from './components/bubble-chart.js';
export { RollupBuildingOverlay } from './components/rollup-building-overlay.js';
export { DimensionSelector } from './components/dimension-selector.js';
export { formatPercent } from './components/format.js';
export { useCostOptimizationSyncs } from './hooks/use-cost-optimization-syncs.js';
export { amountFormatter } from './components/format.js';
