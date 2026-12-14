// Test helpers other packages' tests use, as `@costgoblin/mcp/testing`
// (packages/plugins). Only tests import it.
export type { McpContext } from '../../context.js';
export { fetchRows, fetchRowsPrepared } from './duckdb-rows.js';
export { isRecord } from './json-result.js';
export { parseJsonResult, resultText } from './json-result.js';
