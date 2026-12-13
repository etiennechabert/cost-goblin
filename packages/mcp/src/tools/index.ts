import { z } from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SAVINGS_REQUIREMENT, type Requirement } from '@costgoblin/core';
import type { McpContext } from '../context.js';
import { getCostOverview } from './get-cost-overview.js';
import { listDimensions } from './list-dimensions.js';
import { getFilterValues } from './get-filter-values.js';
import { queryCosts } from './query-costs.js';
import { queryDailyCosts } from './query-daily-costs.js';
import { getBudgets } from './get-budgets.js';
import { getSpendForecast } from './get-spend-forecast.js';
import { queryTrends } from './query-trends.js';
import { queryEntityDetail } from './query-entity-detail.js';
import { queryMissingTags } from './query-missing-tags.js';
import { exploreData } from './explore-data.js';
import { runSql } from './run-sql.js';
import { listBaselines, getBaselineDrift } from './baselines.js';
import { listSavingsRecommendations } from './savings.js';
import { UNTRUSTED_DATA_NOTE } from '../server-instructions.js';
import { toolError, unavailableResult } from './tool-helpers.js';

const dateRangeSchema = z.object({
  start: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Must be YYYY-MM-DD').describe('Start date (YYYY-MM-DD)'),
  end: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Must be YYYY-MM-DD').describe('End date (YYYY-MM-DD)'),
}).optional().describe(
  'Inclusive date range; omitted, the most recent days of consolidated billing data. Either way it stops at the Cost Scope\'s freshness lag: '
  + 'the newest days, whose billing data is still being consolidated, are left out, and the coverage banner says when your range was cut.',
);

const filtersSchema = z.record(z.string(), z.array(z.string())).optional()
  .describe('Filter map: dimension ID -> array of values to include. An empty string "" includes the rows with no value (an untagged resource, an empty field).');

const formatSchema = z.enum(['markdown', 'json', 'csv']).optional().describe(
  'Response format. "markdown" (default) for human-readable tables. ' +
  '"json" for machine-readable rows the LLM can ingest directly without re-parsing markdown — use this when reasoning over many rows or chaining queries. ' +
  '"csv" for downstream tooling. ' +
  'Values are verbatim only in "json": "markdown" and "csv" write a line break inside a value as `\\n`, and "markdown" also escapes a `|` as `\\|`.',
);

/** Every tool description ends with the untrusted-data note (#602). */
function describeTool(description: string): string {
  return `${description} ${UNTRUSTED_DATA_NOTE}`;
}

type ToolText = { content: [{ type: 'text'; text: string }] };

/** Runs a tool that `requires` something of the workspace's billing sources:
 *  without it the tool answers with its plugin's reason instead of running
 *  (`unavailableResult`). Anything thrown, the check's own read included, is
 *  an `Error: …` result, as for every tool. */
async function runRequiring<R extends ToolText>(ctx: McpContext, requires: Requirement, run: () => Promise<R>): Promise<R | ToolText | ReturnType<typeof toolError>> {
  try {
    return (await unavailableResult(ctx, requires)) ?? await run();
  } catch (err: unknown) {
    return toolError(err instanceof Error ? err.message : String(err));
  }
}

export function registerTools(server: McpServer, ctx: McpContext): void {
  server.registerTool(
    'get_cost_overview',
    {
      description: describeTool('Get a high-level overview of cloud costs: total spend, top services, top accounts, available dimensions. Start here.'),
      inputSchema: {
        dateRange: dateRangeSchema,
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await getCostOverview(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'list_dimensions',
    {
      description: describeTool('List all available dimensions (groupBy/filter fields) with their IDs, labels, types, and descriptions.'),
      inputSchema: {
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await listDimensions(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'get_filter_values',
    {
      description: describeTool('Get all values for a dimension with their cost contribution. Useful for discovering what to filter on. ' +
        "Use format:'json' to reuse values as filters: markdown escapes pipes, and markdown and csv both escape line breaks, so a copied value would not match."),
      inputSchema: {
        dimensionId: z.string().describe('Dimension ID (from list_dimensions)'),
        dateRange: dateRangeSchema,
        filters: filtersSchema,
        limit: z.number().optional().describe('Max values to return (default 50)'),
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await getFilterValues(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'query_costs',
    {
      description: describeTool('Break down costs by any dimension. Returns entity table with total cost, percentage, and top-5 service columns.'),
      inputSchema: {
        groupBy: z.string().describe('Dimension ID to group by (e.g. "service", "account", "region", or a tag column)'),
        dateRange: dateRangeSchema,
        filters: filtersSchema,
        limit: z.number().optional().describe('Max rows to return (default 15)'),
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await queryCosts(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'query_daily_costs',
    {
      description: describeTool('Time series of daily (or weekly if window > 14 days) costs broken down by a dimension. Shows top 5 groups.'),
      inputSchema: {
        groupBy: z.string().optional().describe('Dimension ID to group by (default: "service")'),
        dateRange: dateRangeSchema,
        filters: filtersSchema,
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await queryDailyCosts(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'get_spend_forecast',
    {
      description: describeTool('Forecast where a period\'s spend will end: spend so far plus the recent daily run rate for the days left, with a likely range. Use it for "where will this month land?" and to compare against a budget. A period that is already over returns its actual total.'),
      inputSchema: {
        dateRange: z.object({
          start: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Must be YYYY-MM-DD').describe('First day of the period (YYYY-MM-DD)'),
          end: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Must be YYYY-MM-DD').describe('Last day of the period (YYYY-MM-DD)'),
        }).optional().describe('The period to forecast, inclusive, usually one that is still running; omitted, the current calendar month. Unlike the other tools\' ranges it is not cut at the freshness lag: the days without data yet are the ones forecast.'),
        filters: filtersSchema,
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await getSpendForecast(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'get_budgets',
    {
      description: describeTool('List the monthly budgets set in the app and where each stands for a month: budget, spend so far, forecast for the month end, and a status (on track, at risk, forecast over budget, over budget). Use it for "are we on budget?". Budgets are created in the app, not through this tool.'),
      inputSchema: {
        month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Must be YYYY-MM').optional().describe('The calendar month (YYYY-MM); omitted, the current month. A month that is over reports its actual totals.'),
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await getBudgets(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'query_trends',
    {
      description: describeTool('Compare current period vs previous period. Shows top increases and savings with delta and % change.'),
      inputSchema: {
        groupBy: z.string().describe('Dimension ID to group by'),
        dateRange: dateRangeSchema,
        filters: filtersSchema,
        deltaThreshold: z.number().optional().describe('Min absolute delta to include, in the currency the amounts are in (default 1)'),
        percentThreshold: z.number().optional().describe('Min % change to include (default 5%). An entity with no previous-period cost (new spend or a new credit) always passes, shown as +100% / -100%'),
        limit: z.number().optional().describe('Max rows per section (default 15)'),
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await queryTrends(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'query_entity_detail',
    {
      description: describeTool('Deep dive on a single entity: total cost, service breakdown, account breakdown, daily trend.'),
      inputSchema: {
        entity: z.string().describe('Entity value (e.g. account name, service name, tag value)'),
        dimension: z.string().describe('Dimension ID the entity belongs to'),
        dateRange: dateRangeSchema,
        filters: filtersSchema,
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await queryEntityDetail(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'query_missing_tags',
    {
      description: describeTool('Find untagged resources and their cost. Shows actionable (taggable) vs likely-untaggable breakdown.'),
      inputSchema: {
        tagDimension: z.string().describe('Tag dimension ID to check (e.g. "tag_team", "tag_environment")'),
        dateRange: dateRangeSchema,
        filters: filtersSchema,
        minCost: z.number().optional().describe('Min cost per resource to include, in the currency the amounts are in (default 10)'),
        limit: z.number().optional().describe('Max resources to show (default 20)'),
        placeholderPatterns: z.array(z.string()).optional().describe(
          'SQL LIKE patterns (case-insensitive) whose matching tag values are treated as missing in addition to NULL and empty string. ' +
          'Defaults to ["unknown-%", "unknown_%", "unassigned-%", "unassigned_%", "none", "n/a", "tbd"] — common backfill placeholders that are not real tags. ' +
          'Pass an empty array to count any non-null non-empty value as tagged.',
        ),
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await queryMissingTags(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'explore_data',
    {
      description: describeTool('Browse raw CUR line items or aggregated data. Use groupByColumns for aggregation, omit for raw rows.'),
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
    },
    async (params) => {
      try {
        return await exploreData(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'run_sql',
    {
      description: describeTool('Run an ad-hoc SELECT query. A "costs" CTE is pre-defined with the dataset for the given date range (default: the last 60 days of consolidated billing data). Write: SELECT ... FROM costs WHERE ... At most `limit` rows (default 100, max 500) are returned, even when the query has its own LIMIT; a note says when more rows exist. Values come back as DuckDB writes them (dates YYYY-MM-DD, lists and structs as JSON); numbers, DECIMAL included, as doubles: cast to VARCHAR to keep more than 15 significant digits.'),
      inputSchema: {
        sql: z.string().describe('SQL query: one SELECT/WITH statement. A PIVOT goes inside a SELECT and must list its values (SELECT * FROM (PIVOT costs ON service IN (\'A\', \'B\') USING sum(cost))). A "costs" CTE with columns: usage_date, account_id, account_name, region, service, service_code, service_category, charge_category, pricing_category, commitment_status, operation, sku_meter, description, short_description (the description without the price, region and ids AWS writes into it, cut to the Short Description dimension\'s maximum length, 50 characters unless set, with … where it was longer), resource_id, usage_amount, cost, list_cost, plus one column per tag dimension, named as list_dimensions\' SQL Column (tag_<key>_<hash>, not the tag_<key> id).'),
        dateRange: dateRangeSchema,
        limit: z.number().int().min(1).optional().describe('Max rows returned (integer, default 100, values above 500 are clamped to 500). The cap always applies, even when the query has its own LIMIT; page with LIMIT/OFFSET inside the query.'),
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await runSql(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'list_savings_recommendations',
    {
      description: describeTool('List AWS Cost Optimization Hub savings recommendations as the app\'s Savings view counts them: one action per resource and one option per commitment pool '
        + '(other terms, and the EC2 Instance Savings Plans and RIs a Compute Savings Plan covers, are alternatives, not extra savings), commitments scaled down by the spend the counted resource actions remove. '
        + 'Reads each provider\'s latest COH snapshot, with the commitment term and hidden action types set in the Savings view.'),
      inputSchema: {
        actionType: z.string().optional().describe('Only actions of this COH action type, e.g. "Rightsize", "MigrateToGraviton", "PurchaseSavingsPlans"'),
        limit: z.number().int().min(1).optional().describe('Max actions to return (integer, default 25, values above 200 are clamped to 200), highest savings first'),
        format: formatSchema,
      },
    },
    async params => runRequiring(ctx, SAVINGS_REQUIREMENT, () => listSavingsRecommendations(ctx, params)),
  );

  server.registerTool(
    'list_baselines',
    {
      description: describeTool('List cost baselines and their drift: current vs the normal band, with potential (above floor) and realized (below ceiling) monthly savings. Use status="actionable" to see scopes drifting up or hitting new lows.'),
      inputSchema: {
        status: z.enum(['over', 'under', 'in-band', 'insufficient-data', 'actionable']).optional().describe('Filter by drift status'),
        limit: z.number().optional().describe('Max baselines to return (default 25), ranked by potential savings'),
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await listBaselines(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    'get_baseline_drift',
    {
      description: describeTool('Drift detail for one baseline: current vs band, potential/realized savings, and the recent snapshot trend. Identify the baseline by id (from list_baselines) or a substring match on its scope/name.'),
      inputSchema: {
        id: z.string().optional().describe('Baseline id from list_baselines'),
        match: z.string().optional().describe('Substring to match against the baseline scope/name (e.g. "AmazonRDS")'),
        format: formatSchema,
      },
    },
    async (params) => {
      try {
        return await getBaselineDrift(ctx, params);
      } catch (err: unknown) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
