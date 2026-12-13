import { coreTools } from './core.js';
import { forecastTools } from './forecast.js';
import { budgetsTools } from './budgets.js';
import { trendsTools } from './trends.js';
import { tagsTools } from './tags.js';
import { explorerTools } from './explorer.js';
import { aiAssistantTools } from './ai-assistant.js';
import { findingsTools } from './findings.js';
import { baselinesTools } from './baselines.js';
import type { PluginTool } from '../tools/define-tool.js';

/** Every MCP tool, plugin by plugin. A new tool goes in its plugin's list. */
export const PLUGIN_TOOLS: readonly PluginTool[] = [
  ...coreTools,
  ...forecastTools,
  ...budgetsTools,
  ...trendsTools,
  ...tagsTools,
  ...explorerTools,
  ...aiAssistantTools,
  ...findingsTools,
  ...baselinesTools,
];
