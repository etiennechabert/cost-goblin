import { z } from 'zod/v4';
import { exploreData } from './explore-data.js';
import { dateRangeSchema, defineTool, filtersSchema, formatSchema } from '@costgoblin/mcp/plugin-kit';
import type { PluginTool } from '@costgoblin/mcp/plugin-kit';

/** The explorer plugin's tools: line items, raw or aggregated. */
export const explorerTools: readonly PluginTool[] = [
  defineTool({
    name: 'explore_data',
    description: 'Browse raw CUR line items or aggregated data. Use groupByColumns for aggregation, omit for raw rows.',
    inputSchema: {
      dateRange: dateRangeSchema,
      filters: filtersSchema,
      groupByColumns: z.array(z.string()).optional()
        .describe('Columns to GROUP BY for aggregation (e.g. ["service", "region"]); a tag dimension is accepted by its ID or SQL Column from list_dimensions. Omit for raw rows.'),
      sort: z.object({
        column: z.string(),
        direction: z.enum(['asc', 'desc']),
      }).optional().describe('Sort order'),
      limit: z.number().int().min(1).optional().describe('Max rows (integer, default 50, values above 200 are clamped to 200)'),
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => exploreData(ctx, params)),
  }),
];
