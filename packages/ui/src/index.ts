export type {
  CostApi,
  Dimension,
} from './api/CostApi.js';

export { cn } from './lib/utils.js';

export { useCostApi, CostApiProvider } from './hooks/use-cost-api.js';
export { useQuery } from './hooks/use-query.js';
export { useReducedMotion } from './hooks/use-reduced-motion.js';
export { useModalLayerCount } from './hooks/modal-layers.js';
export { UnsavedChangesProvider, useUnsavedChanges, useConfirmLeave, useHasUnsavedChanges } from './hooks/use-unsaved-changes.js';

export { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from './components/ui/card.js';
export { UpdatingBadge } from './components/updating-badge.js';
export { RollupStatusDetail } from './components/rollup-status-detail.js';
export { RollupBuildingOverlay } from './components/rollup-building-overlay.js';
export { rollupGate } from './lib/rollup-gate.js';
export type { RollupGateState } from './lib/rollup-gate.js';
export { monthsInRange } from './lib/dates.js';
export { Button, buttonVariants } from './components/ui/button.js';
export type { ButtonProps } from './components/ui/button.js';
export { Calendar } from './components/ui/calendar.js';
export type { CalendarProps } from './components/ui/calendar.js';
export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor } from './components/ui/popover.js';
export { ButtonTooltip } from './components/ui/tooltip.js';
export type { TooltipStatus } from './components/ui/tooltip.js';
export { Dialog, DialogTrigger, DialogPortal, DialogClose, DialogOverlay, DialogContent, DialogTitle, DialogDescription } from './components/ui/dialog.js';

export { ErrorBoundary } from './components/error-boundary.js';
export { BubbleChart } from './components/bubble-chart.js';
export { CostTable } from './components/cost-table.js';
export { EntityPopup } from './components/entity-popup.js';
export { ConfirmModal } from './components/confirm-modal.js';
export { BundleSummaryCard, ImportConfigDialog, ShareConfigDialog, ImportConfigPanel, ShareConfigPanel } from './components/config-sharing.js';
export { SharingActiveBanner } from './components/sharing-active-banner.js';
export { MixedCurrencyNotice } from './components/mixed-currency-notice.js';
export { QueryEngineNotice } from './components/query-engine-notice.js';
export { WorkspaceChip } from './components/workspace-chip.js';
export type { WorkspaceChipProps } from './components/workspace-chip.js';
export { ProfilePicker, filterProfiles } from './components/profile-picker.js';
export { SsoLoginButton, GcloudLoginButton, RetryButton } from './components/sso-login-button.js';
export { CsvExport } from './components/csv-export.js';
export { formatDollars, formatPercent, formatDate, formatRelativeTime, setDisplayCurrency, currencyDisplayKey } from './components/format.js';
export { FilterBar } from './components/filter-bar.js';
export { DateRangePicker, getDefaultDateRange } from './components/date-range-picker.js';
export { SummaryCard } from './components/summary-card.js';
export { DimensionSelector } from './components/dimension-selector.js';
export { PieChart } from './components/pie-chart.js';
export { StackedBarChart } from './components/stacked-bar-chart.js';
export { TopNBarChart } from './components/top-n-bar-chart.js';
export { LineChart } from './components/line-chart.js';
export { TreemapChart } from './components/treemap-chart.js';
export { HeatmapChart } from './components/heatmap-chart.js';
export { FilterActiveBanner } from './components/filter-active-banner.js';
export { CoinRainLoader } from './components/coin-rain-loader.js';
export { SchedulerControls } from './components/scheduler-controls.js';
export { useCostFocus, useCostFocusDispatch, useCostFocusReducer, CostFocusProvider, CostFocusDispatchProvider } from './hooks/use-cost-focus.js';

export { WIDGET_REGISTRY, WIDGET_CATALOG, availableWidgetCatalog } from './widgets/registry.js';
export type { WidgetCatalogEntry } from './widgets/registry.js';
export { widgetFlex } from './widgets/widget.js';
export type { WidgetCommonProps, WidgetComponent } from './widgets/widget.js';

export { CustomView } from './views/custom-view.js';
export { OVERVIEW_SEED_VIEW } from './views/seed-views.js';
export { ViewsEditor } from './views/views-editor.js';
export { ViewsLoadError } from './components/views-load-error.js';
export { CostScopeLoadError } from './components/cost-scope-load-error.js';
export { CostOverview } from './views/cost-overview.js';
export { CostTrends } from './views/cost-trends.js';
export { WhatChanged } from './views/what-changed.js';
export type { DigestTarget } from './views/what-changed.js';
export { MissingTags } from './views/missing-tags.js';
export { Savings } from './views/savings.js';
export { Commitments } from './views/commitments.js';
export { Baselines } from './views/baselines.js';
export { Budgets } from './views/budgets.js';
export { EntityDetail } from './views/entity-detail.js';
export { DataManagement } from './views/data-management.js';
export { DimensionsView } from './views/dimensions.js';
export { CostScopeView } from './views/cost-scope.js';
export { ExplorerView } from './views/explorer.js';
export { SetupWizard } from './views/setup-wizard.js';
export { McpView } from './views/mcp-view.js';
export { PluginsView } from './views/plugins.js';
export { WorkspacesView } from './views/workspaces.js';

export { getDimensionId, isTagDimension, isEnvironmentDimension, isOwnerDimension, isProductDimension } from './lib/dimensions.js';

export { PALETTE_STANDARD, PALETTE_STANDARD_LIGHT, PALETTE_VIVID, PALETTE_VIVID_LIGHT, PALETTE_COLORBLIND, PALETTE_COLORBLIND_LIGHT, getActivePalette } from './lib/palette.js';
export type { PaletteTheme, PaletteType } from './lib/palette.js';
export { PaletteProvider, usePalette } from './hooks/use-palette.js';

export { CommandPalette } from './components/command-palette.js';
export type { NavItem } from './components/command-palette.js';
export { SettingsShell } from './components/settings-shell.js';
export { SETTINGS_TABS, isSettingsTabId } from './settings/registry.js';
export type { SettingsTabId, SettingsTabMeta } from './settings/registry.js';
export { ANALYSIS_PAGES, analysisPage, isPageId, renderAnalysisPage, shownAnalysisPages, useShownAnalysisPages, ShownAnalysisPages } from './plugins/registry.js';
export type { AnalysisPage, AnalysisView, AnalysisViewOf, PageId } from './plugins/registry.js';
export type { PageDefinition, PageHostProps, PageNavContext, PageShellProps } from './plugins/page.js';
export type { DigestPageState } from './plugins/digest/page.js';
export { WorkspaceCapabilitiesProvider, useRequirement, useWorkspaceCapabilities, usePlugin, usePluginStatusesUpdate, checkPlugin, isPluginOffered } from './plugins/capabilities.js';
export type { PluginCheck } from './plugins/capabilities.js';
export type { CapabilityState } from './plugins/capabilities.js';
export { SeveralSourcesGate, SeveralSourcesPanel } from './plugins/several-sources-gate.js';
export { useKeyboardShortcuts, matchesShortcut, formatShortcutLabel } from './hooks/use-keyboard-shortcuts.js';
export type { Shortcut } from './hooks/use-keyboard-shortcuts.js';

export { ReleaseNotes } from './components/release-notes.js';
export { parseReleaseNotes } from './lib/release-notes.js';
export type { ReleaseNoteNode } from './lib/release-notes.js';

export { MockCostApi } from './__fixtures__/mock-api.js';
