import { coreTools } from './core.js';
import { forecastTools } from '@costgoblin/plugins/forecast/mcp';
import { budgetsTools } from '@costgoblin/plugins/budgets/mcp';
import { trendsTools } from '@costgoblin/plugins/trends/mcp';
import { tagsTools } from '@costgoblin/plugins/tags/mcp';
import { explorerTools } from '@costgoblin/plugins/explorer/mcp';
import { aiAssistantTools } from '@costgoblin/plugins/ai-assistant/mcp';
import { findingsTools } from '@costgoblin/plugins/findings/mcp';
import { baselinesTools } from '@costgoblin/plugins/baselines/mcp';
import { PLUGIN_IDS, type PluginId } from '@costgoblin/core';
import type { PluginTool } from '../tools/define-tool.js';

/** Each plugin's MCP tools, under the plugin's id. A new tool goes in its
 *  plugin's list. The AI assistant plugin is the MCP server itself: its tools
 *  are the cost tools every workspace has (`coreTools`) and run_sql. */
export const PLUGIN_TOOLSETS: { readonly [K in PluginId]?: readonly PluginTool[] } = {
  'ai-assistant': [...coreTools, ...aiAssistantTools],
  explorer: explorerTools,
  trends: trendsTools,
  forecast: forecastTools,
  budgets: budgetsTools,
  baselines: baselinesTools,
  tags: tagsTools,
  findings: findingsTools,
};

/** Every MCP tool. The cost tools every workspace has come first, as
 *  tools/list shows them: get_cost_overview tells a client to start there.
 *  The other plugins' follow in the manifest's order. */
export const PLUGIN_TOOLS: readonly PluginTool[] = [
  ...(PLUGIN_TOOLSETS['ai-assistant'] ?? []),
  ...PLUGIN_IDS.filter(id => id !== 'ai-assistant').flatMap(id => PLUGIN_TOOLSETS[id] ?? []),
];
