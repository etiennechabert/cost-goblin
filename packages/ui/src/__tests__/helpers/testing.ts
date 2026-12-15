// Test helpers other packages' tests use, as `@costgoblin/ui/testing`
// (packages/plugins). Only tests import it.
export { MockCostApi, mockDigest, MOCK_MIXED_PROVIDER_CONFIG } from '../../__fixtures__/mock-api.js';
export { CostApiProvider } from '../../hooks/use-cost-api.js';
export { daysAgo, monthsInRange, daysBetween, costsTitle } from '../../lib/dates.js';
export { pinDate } from './pin-date.js';
export { getDefaultDateRange } from '../../components/date-range-picker.js';
export { setReducedMotion } from '../setup.js';
export { setDisplayCurrency } from '../../components/format.js';
export { deferred, rejectWith, settle } from '../deferred.js';
export { commitmentPurchase, resourceAction } from '../../__fixtures__/savings-recommendations.js';
export { PaletteProvider } from '../../hooks/use-palette.js';
export { MOCK_ENDED_RESERVATION, MOCK_RESERVATION, MOCK_SAVINGS_PLAN, mockCommitmentCoverageResult, mockCommitmentsResult } from '../../__fixtures__/commitments.js';
export { HourlyApi } from './hourly-api.js';
export { WorkspaceCapabilitiesProvider } from '../../plugins/capabilities.js';
export { BurndownWidget } from '../../widgets/burndown-widget.js';
export { findBurndownSubtitle } from './burndown.js';
export { FlatDailyApi } from './flat-daily-api.js';
export type { CalendarPeriod } from '../../lib/dates.js';
export { CostFocusDispatchProvider, CostFocusProvider, initialFocusState } from '../../hooks/use-cost-focus.js';
export type { CostFocusAction, CostFocusState } from '../../hooks/use-cost-focus.js';
export { takeMemoRenders } from '../memo-renders.js';
export type { CapabilityState } from '../../plugins/capabilities.js';
export { DEFAULT_TOP_N, topNFor } from '../../widgets/widget.js';
export type { TopNWidgetType, WidgetComponent } from '../../widgets/widget.js';
export { appRegionOf } from '../app-region.js';
export { backdropOf } from '../modal-dom.js';
