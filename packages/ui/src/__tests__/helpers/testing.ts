// Test helpers other packages' tests use, as `@costgoblin/ui/testing`
// (packages/plugins). Only tests import it.
export { MockCostApi, mockDigest, MOCK_MIXED_PROVIDER_CONFIG } from '../../__fixtures__/mock-api.js';
export { CostApiProvider } from '../../hooks/use-cost-api.js';
export { daysAgo, monthsInRange } from '../../lib/dates.js';
export { pinDate } from './pin-date.js';
export { getDefaultDateRange } from '../../components/date-range-picker.js';
export { setReducedMotion } from '../setup.js';
export { setDisplayCurrency } from '../../components/format.js';
export { deferred, rejectWith } from '../deferred.js';
export { commitmentPurchase, resourceAction } from '../../__fixtures__/savings-recommendations.js';
export { PaletteProvider } from '../../hooks/use-palette.js';
export { MOCK_ENDED_RESERVATION, MOCK_RESERVATION, MOCK_SAVINGS_PLAN, mockCommitmentCoverageResult, mockCommitmentsResult } from '../../__fixtures__/commitments.js';
export { HourlyApi } from './hourly-api.js';
