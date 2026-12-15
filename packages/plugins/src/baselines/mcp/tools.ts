import { z } from 'zod/v4';
import { listBaselines, getBaselineDrift } from './baselines.js';
import { defineTool, formatSchema } from '@costgoblin/mcp/plugin-kit';
import type { PluginTool } from '@costgoblin/mcp/plugin-kit';

/** The baselines plugin's tools. */
export const baselinesTools: readonly PluginTool[] = [
  defineTool({
    name: 'list_baselines',
    description: 'List cost baselines and their drift: current vs the normal band, with potential (above floor) and realized (below ceiling) monthly savings. Use status="actionable" to see scopes drifting up or hitting new lows.',
    inputSchema: {
      status: z.enum(['over', 'under', 'in-band', 'insufficient-data', 'actionable']).optional().describe('Filter by drift status'),
      limit: z.number().int().min(1).optional().describe('Max baselines to return (integer, default 25), ranked by potential savings'),
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => listBaselines(ctx, params)),
  }),
  defineTool({
    name: 'get_baseline_drift',
    description: 'Drift detail for one baseline: current vs band, potential/realized savings, and the recent snapshot trend. Identify the baseline by id (from list_baselines) or a substring match on its scope/name.',
    inputSchema: {
      id: z.string().optional().describe('Baseline id from list_baselines'),
      match: z.string().optional().describe('Substring to match against the baseline scope/name (e.g. "AmazonRDS")'),
      format: formatSchema,
    },
    handler: (ctx, guard) => params => guard(() => getBaselineDrift(ctx, params)),
  }),
];
