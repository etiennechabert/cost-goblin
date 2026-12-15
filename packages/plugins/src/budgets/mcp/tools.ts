import { z } from 'zod/v4';
import { getBudgets } from './get-budgets.js';
import { defineTool, formatSchema } from '@costgoblin/mcp/plugin-kit';
import type { PluginTool } from '@costgoblin/mcp/plugin-kit';

/** The budgets plugin's tools. */
export const budgetsTools: readonly PluginTool[] = [
  defineTool({
    name: 'get_budgets',
    description: 'List the monthly budgets set in the app and where each stands for a month: budget, spend so far, forecast for the month end, and a status (on track, at risk, forecast over budget, over budget). Use it for "are we on budget?". Budgets are created in the app, not through this tool.',
    inputSchema: {
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Must be YYYY-MM').optional().describe('The calendar month (YYYY-MM); omitted, the current month. A month that is over reports its actual totals.'),
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => getBudgets(ctx, params)),
  }),
];
