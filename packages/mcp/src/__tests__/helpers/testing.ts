// Test helpers other packages' tests use, as `@costgoblin/mcp/testing`
// (packages/plugins). Only tests import it.
export type { McpContext, RawRow } from '../../context.js';
export { fetchRows, fetchRowsPrepared } from './duckdb-rows.js';
export { isRecord, parseJsonResult, resultText } from './json-result.js';
export { isCsvComment, markdownTables, parseCsvRecord } from './lines.js';
