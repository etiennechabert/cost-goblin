import { z } from 'zod/v4';
import { defineTool, dateRangeSchema, filtersSchema, formatSchema, type PluginTool } from '../tools/define-tool.js';
import { queryMissingTags } from '../tools/query-missing-tags.js';

/** The tags plugin's tools. */
export const tagsTools: readonly PluginTool[] = [
  defineTool({
    name: 'query_missing_tags',
    description: 'Find untagged resources and their cost. Shows actionable (taggable) vs likely-untaggable breakdown.',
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
    handler: (ctx, guard) => params => guard(() => queryMissingTags(ctx, params)),
  }),
];
