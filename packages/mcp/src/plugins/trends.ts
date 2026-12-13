import { z } from 'zod/v4';
import { defineTool, dateRangeSchema, filtersSchema, formatSchema, type PluginTool } from '../tools/define-tool.js';
import { queryTrends } from '../tools/query-trends.js';

/** The trends plugin's tools. */
export const trendsTools: readonly PluginTool[] = [
  defineTool({
    name: 'query_trends',
    description: 'Compare current period vs previous period. Shows top increases and savings with delta and % change.',
    inputSchema: {
      groupBy: z.string().describe('Dimension ID to group by'),
      dateRange: dateRangeSchema,
      filters: filtersSchema,
      deltaThreshold: z.number().optional().describe('Min absolute delta to include, in the currency the amounts are in (default 1)'),
      percentThreshold: z.number().optional().describe('Min % change to include (default 5%). An entity with no previous-period cost (new spend or a new credit) always passes, shown as +100% / -100%'),
      limit: z.number().optional().describe('Max rows per section (default 15)'),
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => queryTrends(ctx, params)),
  }),
];
