import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpContext } from '../context.js';
import { PLUGIN_IDS, type PluginStatuses } from '@costgoblin/core';
import { PLUGIN_TOOLS, PLUGIN_TOOLSETS } from '../plugins/index.js';

/** Registers the tools of every plugin that is on (packages/mcp/src/plugins/).
 *  Without `plugins` (a host that has none, or a plugins.yaml that doesn't
 *  load) every tool is registered. The AI assistant's own tools always are:
 *  the server runs only while that plugin is on. Each call runs through the
 *  tool's guard: an `Error: …` result for anything thrown, and the plugin's
 *  reason instead of a run when the workspace's sources lack what the tool
 *  `requires`. */
export function registerTools(server: McpServer, ctx: McpContext, plugins?: PluginStatuses | null): void {
  for (const tool of PLUGIN_TOOLS) {
    if (plugins === undefined || plugins === null || isOffered(tool.name, plugins)) tool.register(server, ctx);
  }
}

function isOffered(toolName: string, plugins: PluginStatuses): boolean {
  const owner = PLUGIN_IDS.find(id => (PLUGIN_TOOLSETS[id] ?? []).some(t => t.name === toolName));
  return owner === undefined || owner === 'ai-assistant' || plugins[owner].status === 'on';
}
