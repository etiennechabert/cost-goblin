import { z } from 'zod/v4';
import { getSpendForecast } from './get-spend-forecast.js';
import { defineTool, filtersSchema, formatSchema } from '@costgoblin/mcp/plugin-kit';
import type { PluginTool } from '@costgoblin/mcp/plugin-kit';

/** The forecast plugin's tools. */
export const forecastTools: readonly PluginTool[] = [
  defineTool({
    name: 'get_spend_forecast',
    description: 'Forecast where a period\'s spend will end: spend so far plus the recent daily run rate for the days left, with a likely range. Use it for "where will this month land?" and to compare against a budget. A period that is already over returns its actual total.',
    inputSchema: {
      dateRange: z.object({
        start: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Must be YYYY-MM-DD').describe('First day of the period (YYYY-MM-DD)'),
        end: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Must be YYYY-MM-DD').describe('Last day of the period (YYYY-MM-DD)'),
      }).optional().describe('The period to forecast, inclusive, usually one that is still running; omitted, the current calendar month. Unlike the other tools\' ranges it is not cut at the freshness lag: the days without data yet are the ones forecast.'),
      filters: filtersSchema,
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => getSpendForecast(ctx, params)),
  }),
];
