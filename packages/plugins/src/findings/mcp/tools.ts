import { z } from 'zod/v4';
import { SAVINGS_REQUIREMENT } from '@costgoblin/core';
import { listSavingsRecommendations } from './savings.js';
import { defineTool, formatSchema } from '@costgoblin/mcp/plugin-kit';
import type { PluginTool } from '@costgoblin/mcp/plugin-kit';

/** The findings plugin's tools. */
export const findingsTools: readonly PluginTool[] = [
  defineTool({
    name: 'list_savings_recommendations',
    description: 'List AWS Cost Optimization Hub savings recommendations as the app\'s Savings view counts them: one action per resource and one option per commitment pool '
      + '(other terms, and the EC2 Instance Savings Plans and RIs a Compute Savings Plan covers, are alternatives, not extra savings), commitments scaled down by the spend the counted resource actions remove. '
      + 'Reads each provider\'s latest COH snapshot, with the commitment term and hidden action types set in the Savings view.',
    inputSchema: {
      actionType: z.string().optional().describe('Only actions of this COH action type, e.g. "Rightsize", "MigrateToGraviton", "PurchaseSavingsPlans"'),
      limit: z.number().int().min(1).optional().describe('Max actions to return (integer, default 25, values above 200 are clamped to 200), highest savings first'),
      format: formatSchema,
    },
    requires: SAVINGS_REQUIREMENT,
    handler: (ctx, guard) => params => guard(() => listSavingsRecommendations(ctx, params)),
  }),
];
