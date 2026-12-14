// What a plugin's MCP layer (`packages/plugins/src/<plugin>/mcp/`) may use
// from this package, as `@costgoblin/mcp/plugin-kit`. Nothing reachable from
// here may import `@costgoblin/plugins`: the server lists the plugins'
// tools, so a plugin reaching back into that would be an import cycle
// (`packages/plugins/src/__tests__/import-graph.test.ts`).
export type { McpContext } from './context.js';
export { defineTool, dateRangeSchema, filtersSchema, formatSchema } from './tools/define-tool.js';
export type { PluginTool } from './tools/define-tool.js';
export { truncateFooter, truncateRows } from './formatters/cost.js';
export type { Cell, Column, StructuredResult, Table } from './formatters/result.js';
export {
  buildQueryContextOpts,
  computeDataCoverage,
  emptyRangeResult,
  resolveEntityName,
  resolveFormat,
  resolveToolDateRange,
  structuredToolResult,
  toDimensionId,
  toDollars,
  toFilterMap,
  toNum,
  toStr,
  withinLagResult,
} from './tools/tool-helpers.js';
export { formatDollars } from './formatters/cost.js';
export { lookupDimension } from './tools/tool-helpers.js';
export { redactHome, toSingleLine } from './formatters/neutralize.js';
export type { MetaField } from './formatters/result.js';
export { toolResult } from './tools/tool-helpers.js';
