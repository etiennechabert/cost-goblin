import { z } from 'zod/v4';
import type { McpServer, ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ZodRawShapeCompat } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { Requirement } from '@costgoblin/core';
import type { McpContext } from '../context.js';
import { UNTRUSTED_DATA_NOTE } from '../server-instructions.js';
import { toolError, unavailableResult } from './tool-helpers.js';

export const dateRangeSchema = z.object({
  start: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Must be YYYY-MM-DD').describe('Start date (YYYY-MM-DD)'),
  end: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Must be YYYY-MM-DD').describe('End date (YYYY-MM-DD)'),
}).optional().describe(
  'Inclusive date range; omitted, the most recent days of consolidated billing data. Either way it stops at the Cost Scope\'s freshness lag: '
  + 'the newest days, whose billing data is still being consolidated, are left out, and the coverage banner says when your range was cut.',
);

export const filtersSchema = z.record(z.string(), z.array(z.string())).optional()
  .describe('Filter map: dimension ID -> array of values to include. An empty string "" includes the rows with no value (an untagged resource, an empty field).');

export const formatSchema = z.enum(['markdown', 'json', 'csv']).optional().describe(
  'Response format. "markdown" (default) for human-readable tables. ' +
  '"json" for machine-readable rows the LLM can ingest directly without re-parsing markdown — use this when reasoning over many rows or chaining queries. ' +
  '"csv" for downstream tooling. ' +
  'Values are verbatim only in "json": "markdown" and "csv" write a line break inside a value as `\\n`, and "markdown" also escapes a `|` as `\\|`.',
);

/** Every tool description ends with the untrusted-data note (#602). */
export function describeTool(description: string): string {
  return `${description} ${UNTRUSTED_DATA_NOTE}`;
}

export type ToolText = { content: [{ type: 'text'; text: string }] };

/** Runs one call of a tool: anything thrown, the requirement check's own
 *  read included, becomes an `Error: …` result rather than a protocol error,
 *  and a tool that `requires` something its workspace's sources lack answers
 *  with its plugin's reason instead of running (`unavailableResult`). */
export type ToolGuard = <R extends ToolText>(run: () => Promise<R>) => Promise<R | ToolText | ReturnType<typeof toolError>>;

/** One MCP tool, as its plugin declares it. `description` is written without
 *  the untrusted-data note, which registration appends. */
export interface ToolDefinition<S extends ZodRawShapeCompat> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: S;
  /** What the workspace's billing sources must provide for the tool to run. */
  readonly requires?: Requirement;
  /** The call handler, given the context and the guard to run it through. */
  readonly handler: (ctx: McpContext, guard: ToolGuard) => ToolCallback<S>;
}

/** A tool ready for the server: its declaration, and how to register it. */
export interface PluginTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ZodRawShapeCompat;
  readonly requires?: Requirement;
  readonly register: (server: McpServer, ctx: McpContext) => void;
}

function toolGuard(ctx: McpContext, requires: Requirement | undefined): ToolGuard {
  return async (run) => {
    try {
      const unavailable = requires === undefined ? null : await unavailableResult(ctx, requires);
      return unavailable ?? await run();
    } catch (err: unknown) {
      return toolError(err instanceof Error ? err.message : String(err));
    }
  };
}

export function defineTool<S extends ZodRawShapeCompat>(definition: ToolDefinition<S>): PluginTool {
  const { name, description, inputSchema, requires, handler } = definition;
  return {
    name,
    description,
    inputSchema,
    ...(requires === undefined ? {} : { requires }),
    register(server, ctx) {
      server.registerTool(name, { description: describeTool(description), inputSchema }, handler(ctx, toolGuard(ctx, requires)));
    },
  };
}
