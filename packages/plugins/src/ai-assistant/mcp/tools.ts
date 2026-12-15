import { z } from 'zod/v4';
import { runSql } from './run-sql.js';
import { dateRangeSchema, defineTool, formatSchema } from '@costgoblin/mcp/plugin-kit';
import type { PluginTool } from '@costgoblin/mcp/plugin-kit';

/** The AI assistant plugin's own tools: ad-hoc SQL over the costs. */
export const aiAssistantTools: readonly PluginTool[] = [
  defineTool({
    name: 'run_sql',
    description: 'Run an ad-hoc SELECT query. A "costs" CTE is pre-defined with the dataset for the given date range (default: the last 60 days of consolidated billing data). Write: SELECT ... FROM costs WHERE ... At most `limit` rows (default 100, max 500) are returned, even when the query has its own LIMIT; a note says when more rows exist. Values come back as DuckDB writes them (dates YYYY-MM-DD, lists and structs as JSON); numbers, DECIMAL included, as doubles: cast to VARCHAR to keep more than 15 significant digits.',
    inputSchema: {
      sql: z.string().describe('SQL query: one SELECT/WITH statement. A PIVOT goes inside a SELECT and must list its values (SELECT * FROM (PIVOT costs ON service IN (\'A\', \'B\') USING sum(cost))). A "costs" CTE with columns: usage_date, account_id, account_name, region, service, service_code, service_category, charge_category, pricing_category, commitment_status, operation, sku_meter, description, short_description (the description without the price, region and ids AWS writes into it, cut to the Short Description dimension\'s maximum length, 50 characters unless set, with … where it was longer), resource_id, usage_amount, cost, list_cost, plus one column per tag dimension, named as list_dimensions\' SQL Column (tag_<key>_<hash>, not the tag_<key> id).'),
      dateRange: dateRangeSchema,
      limit: z.number().int().min(1).optional().describe('Max rows returned (integer, default 100, values above 500 are clamped to 500). The cap always applies, even when the query has its own LIMIT; page with LIMIT/OFFSET inside the query.'),
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => runSql(ctx, params)),
  }),
];
