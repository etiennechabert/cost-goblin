import { coreTools } from './core.js';
import { forecastTools } from './forecast.js';
import { budgetsTools } from './budgets.js';
import { trendsTools } from './trends.js';
import { tagsTools } from './tags.js';
import { explorerTools } from './explorer.js';
import { aiAssistantTools } from './ai-assistant.js';
import { findingsTools } from './findings.js';
import { baselinesTools } from './baselines.js';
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

/** Every MCP tool, in the manifest's plugin order. */
export const PLUGIN_TOOLS: readonly PluginTool[] = PLUGIN_IDS.flatMap(id => PLUGIN_TOOLSETS[id] ?? []);
