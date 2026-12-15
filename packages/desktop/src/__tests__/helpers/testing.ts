// Test helpers other packages' tests use, as `@costgoblin/desktop/testing`
// (packages/plugins). Only tests import it. A test's `vi.mock('electron', …)`
// factory loads this module, so, like electron-fake.ts, it re-exports no
// value of a production module: one would load while the handlers are still
// importing `electron`, and re-enter that chain half-initialised.
export { fetchRows, fetchRowsPrepared } from './duckdb-rows.js';
export { fakeElectronModule, fakeSentryModule } from './electron-fake.js';
