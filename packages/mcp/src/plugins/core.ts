import { z } from 'zod/v4';
import { defineTool, dateRangeSchema, filtersSchema, formatSchema, type PluginTool } from '../tools/define-tool.js';
import { getCostOverview } from '../tools/get-cost-overview.js';
import { getFilterValues } from '../tools/get-filter-values.js';
import { getSpendForecast } from '../tools/get-spend-forecast.js';
import { listDimensions } from '../tools/list-dimensions.js';
import { queryCosts } from '../tools/query-costs.js';
import { queryDailyCosts } from '../tools/query-daily-costs.js';
import { queryEntityDetail } from '../tools/query-entity-detail.js';

/** The cost tools every workspace has: the overview, dimensions and their values, breakdowns, daily series, one entity's detail and the spend forecast. */
export const coreTools: readonly PluginTool[] = [
  defineTool({
    name: 'get_cost_overview',
    description: 'Get a high-level overview of cloud costs: total spend, top services, top accounts, available dimensions. Start here.',
    inputSchema: {
      dateRange: dateRangeSchema,
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => getCostOverview(ctx, params)),
  }),
  defineTool({
    name: 'list_dimensions',
    description: 'List all available dimensions (groupBy/filter fields) with their IDs, labels, types, and descriptions.',
    inputSchema: {
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => listDimensions(ctx, params)),
  }),
  defineTool({
    name: 'get_filter_values',
    description: 'Get all values for a dimension with their cost contribution. Useful for discovering what to filter on. ' +
      "Use format:'json' to reuse values as filters: markdown escapes pipes, and markdown and csv both escape line breaks, so a copied value would not match.",
    inputSchema: {
      dimensionId: z.string().describe('Dimension ID (from list_dimensions)'),
      dateRange: dateRangeSchema,
      filters: filtersSchema,
      limit: z.number().optional().describe('Max values to return (default 50)'),
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => getFilterValues(ctx, params)),
  }),
  defineTool({
    name: 'query_costs',
    description: 'Break down costs by any dimension. Returns entity table with total cost, percentage, and top-5 service columns.',
    inputSchema: {
      groupBy: z.string().describe('Dimension ID to group by (e.g. "service", "account", "region", or a tag column)'),
      dateRange: dateRangeSchema,
      filters: filtersSchema,
      limit: z.number().optional().describe('Max rows to return (default 15)'),
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => queryCosts(ctx, params)),
  }),
  defineTool({
    name: 'query_daily_costs',
    description: 'Time series of daily (or weekly if window > 14 days) costs broken down by a dimension. Shows top 5 groups.',
    inputSchema: {
      groupBy: z.string().optional().describe('Dimension ID to group by (default: "service")'),
      dateRange: dateRangeSchema,
      filters: filtersSchema,
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => queryDailyCosts(ctx, params)),
  }),
  defineTool({
    name: 'query_entity_detail',
    description: 'Deep dive on a single entity: total cost, service breakdown, account breakdown, daily trend.',
    inputSchema: {
      entity: z.string().describe('Entity value (e.g. account name, service name, tag value)'),
      dimension: z.string().describe('Dimension ID the entity belongs to'),
      dateRange: dateRangeSchema,
      filters: filtersSchema,
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => queryEntityDetail(ctx, params)),
  }),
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
