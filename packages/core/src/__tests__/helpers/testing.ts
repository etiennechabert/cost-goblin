// Test helpers other packages' tests use, as `@costgoblin/core/testing`
// (packages/plugins). Only tests import it.
import { join } from 'node:path';

export { queryAll, runPrepared, substituteParams } from './duckdb-rows.js';
export type { Row } from './duckdb-rows.js';
export { resolveRelative, runtimeSpecifiers } from './import-graph.js';
export { FIXTURE_PROVIDER_NAME } from '../../__fixtures__/layout.js';

/** The synthetic Parquet tree the test run's global setup generates. */
export const SYNTHETIC_DIR = join(import.meta.dirname, '..', '..', '__fixtures__', 'synthetic');
