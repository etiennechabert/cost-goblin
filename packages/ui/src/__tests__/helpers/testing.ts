// Test helpers other packages' tests use, as `@costgoblin/ui/testing`
// (packages/plugins). Only tests import it.
export { MockCostApi } from '../../__fixtures__/mock-api.js';
export { CostApiProvider } from '../../hooks/use-cost-api.js';
export { daysAgo } from '../../lib/dates.js';
export { pinDate } from './pin-date.js';
export { getDefaultDateRange } from '../../components/date-range-picker.js';
export { monthsInRange } from '../../lib/dates.js';
export { setReducedMotion } from '../setup.js';
export { setDisplayCurrency } from '../../components/format.js';
export { deferred } from '../deferred.js';
export { commitmentPurchase, resourceAction } from '../../__fixtures__/savings-recommendations.js';
