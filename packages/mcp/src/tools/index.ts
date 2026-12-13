import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpContext } from '../context.js';
import { PLUGIN_TOOLS } from '../plugins/index.js';

/** Registers every plugin's tools (packages/mcp/src/plugins/). Each call
 *  runs through the tool's guard: an `Error: …` result for anything thrown,
 *  and the plugin's reason instead of a run when the workspace's sources lack
 *  what the tool `requires`. */
export function registerTools(server: McpServer, ctx: McpContext): void {
  for (const tool of PLUGIN_TOOLS) tool.register(server, ctx);
}
