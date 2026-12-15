// Test helpers other packages' tests use, as `@costgoblin/desktop/testing`
// (packages/plugins). Only tests import it.
export { fetchRows, fetchRowsPrepared } from './duckdb-rows.js';
export { fakeElectronModule, fakeSentryModule } from './electron-fake.js';
