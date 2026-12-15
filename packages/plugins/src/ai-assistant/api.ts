// The AI assistant plugin's contract with the renderer. Pure data and types:
// the sandboxed preload bundles this file through `@costgoblin/core/api`.
import type { ChannelMap } from '@costgoblin/core/api';

/** The AI assistant plugin: the embedded MCP server. */
export interface AiAssistantApi {
  /** Whether the embedded MCP server is listening right now. */
  getMcpServerRunning(): Promise<boolean>;
  /** Enable or disable the embedded MCP server (opt-in, OFF by default). The
   *  choice is saved per workspace as `mcp.enabled` in ui-preferences.json and
   *  honoured at every launch. Enabling starts the server and saves ON only
   *  once it listens; a failed start saves OFF and rejects. Disabling saves OFF,
   *  then stops the server. */
  setMcpServerRunning(enabled: boolean): Promise<void>;
  /** The shared secret a client must send as an `Authorization: Bearer <token>`
   *  header to reach the MCP server. The server never reads it from the URL. */
  getMcpToken(): Promise<string>;
  /** Rotate the MCP token, restarting the server if running. Returns the new
   *  token. Existing clients must update their config to keep working. */
  regenerateMcpToken(): Promise<string>;
}

export const aiAssistantChannels = {
  getMcpServerRunning: { channel: 'mcp:get-running', args: 0 },
  setMcpServerRunning: { channel: 'mcp:set-running', args: 1 },
  getMcpToken: { channel: 'mcp:get-token', args: 0 },
  regenerateMcpToken: { channel: 'mcp:regenerate-token', args: 0 },
} satisfies ChannelMap<AiAssistantApi>;
