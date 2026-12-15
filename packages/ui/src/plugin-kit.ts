// What a plugin's UI layer (`packages/plugins/src/<plugin>/ui/`) may use from
// this package, as `@costgoblin/ui/plugin-kit`. Nothing reachable from here
// may import `@costgoblin/plugins`: the page registry imports the plugins'
// pages, so a plugin reaching back into it would be an import cycle
// (`packages/plugins/src/__tests__/import-graph.test.ts`).
export type { PageDefinition } from './plugins/page.js';
export { CoinRainLoader } from './components/coin-rain-loader.js';
export { DataTable } from './components/data-table.js';
export type { TableColumn } from './lib/table-types.js';
export { DateRangePicker, switchGranularity } from './components/date-range-picker.js';
export type { Granularity } from './components/date-range-picker.js';
export { amountFormatter, amountLabel, formatDollars, formatPercent, formatRelativeTime, signedDollars, formatDate, formatShare } from './components/format.js';
export { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover.js';
export { useCostApi } from './hooks/use-cost-api.js';
export { useQuery } from './hooks/use-query.js';
export { useViewDateRange } from './hooks/use-view-date-range.js';
export { getDimensionId, isTagDimension, EMPTY_VALUE_LABEL } from './lib/dimensions.js';
export { rollupGate } from './lib/rollup-gate.js';
export { BubbleChart } from './components/bubble-chart.js';
export { RollupBuildingOverlay } from './components/rollup-building-overlay.js';
export { DimensionSelector } from './components/dimension-selector.js';
export { useCostOptimizationSyncs } from './hooks/use-cost-optimization-syncs.js';
export { carriedTopN, untitled } from './plugins/dashboards/widget-definition.js';
export type { WidgetDefinition } from './plugins/dashboards/widget-definition.js';
export { BaselineMicroBar } from './components/baseline-micro-bar.js';
export { Dialog, DialogClose, DialogContent, DialogTitle } from './components/ui/dialog.js';
export type { WidgetCommonProps } from './widgets/widget.js';
export { topNFor } from './widgets/widget.js';
export { Slider } from './components/ui/slider.js';
export { useLagDays } from './hooks/use-lag-days.js';
export { daysAgo, totalTitle } from './lib/dates.js';
export { useBarDragSelect } from './hooks/use-bar-drag-select.js';
export { useHourlyConfigured, useHourlyRetentionDays } from './hooks/use-hourly-configured.js';
export { Card, CardContent, CardHeader, CardTitle } from './components/ui/card.js';
export { HourlyHintBanner } from './components/hourly-hint-banner.js';
export { bucketKeyToDate, formatBucketKey, normalizeHourKey, periodBarsRange, resolveZoomDrag, shouldAutoSwitchToHourly } from './lib/drag-select.js';
export { fillPeriodBuckets, fillRangeBuckets } from './lib/period-fill.js';
export { focusOnMount } from './lib/focus-on-mount.js';
export { useSeriesColors } from './hooks/use-palette.js';
export { filtersEmptyGroup } from './lib/agg-column.js';
export type { SeriesColors } from './lib/palette.js';
export { FilterBar } from './components/filter-bar.js';
export { SegmentBarChart } from './components/segment-bar-chart.js';
export type { SegmentBar, SegmentSeries } from './components/segment-bar-chart.js';
