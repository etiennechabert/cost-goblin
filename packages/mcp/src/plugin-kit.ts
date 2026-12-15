// What a plugin's MCP layer (`packages/plugins/src/<plugin>/mcp/`) may use
// from this package, as `@costgoblin/mcp/plugin-kit`. Nothing reachable from
// here may import `@costgoblin/plugins`: the server lists the plugins'
// tools, so a plugin reaching back into that would be an import cycle
// (`packages/plugins/src/__tests__/import-graph.test.ts`).
export type { McpContext } from './context.js';
export { defineTool, dateRangeSchema, filtersSchema, formatSchema } from './tools/define-tool.js';
export type { PluginTool } from './tools/define-tool.js';
export { formatDollars, truncateFooter, truncateRows } from './formatters/cost.js';
export type { Cell, Column, MetaField, StructuredResult, Table } from './formatters/result.js';
export { redactHome, toSingleLine } from './formatters/neutralize.js';
export { readDailyTotals } from './tools/get-spend-forecast.js';
export {
  buildQueryContextOpts,
  computeDataCoverage,
  emptyRangeResult,
  getQueryProviders,
  getWorkspaceCurrency,
  lookupDimension,
  resolveEntityName,
  resolveFormat,
  resolveToolDateRange,
  structuredToolResult,
  toDateRange,
  toDimensionId,
  toDollars,
  toFilterMap,
  toNum,
  toStr,
  toolError,
  toolResult,
  withinLagResult,
} from './tools/tool-helpers.js';
