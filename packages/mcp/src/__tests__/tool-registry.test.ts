import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { asBucketPath, asProviderName, PLUGIN_IDS, PLUGINS, resolvePluginStatuses, workspaceCapabilities, type CostGoblinConfig, type ProviderConfig } from '@costgoblin/core';
import type { McpContext } from '../context.js';
import { PLUGIN_TOOLS, PLUGIN_TOOLSETS } from '../plugins/index.js';
import { registerTools } from '../tools/index.js';
import { isRecord } from './helpers/json-result.js';

// registerTools wires each tool to the MCP server and turns anything the tool
// throws into an `Error: …` tool result (isError) instead of a protocol error.
// Driven over an in-memory transport: the real SDK client and server, no HTTP.

interface ToolOutcome {
  readonly text: string;
  readonly isError: boolean;
}

interface Connection {
  readonly client: Client;
  close(): Promise<void>;
}

async function connect(ctx: McpContext): Promise<Connection> {
  const server = new McpServer({ name: 'costgoblin', version: 'test' }, { capabilities: { tools: {} } });
  registerTools(server, ctx);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'tool-registry-test', version: '0.0.0' });
  await client.connect(clientTransport);
  return {
    client,
    async close() {
      await client.close();
      await server.close();
    },
  };
}

async function callTool(client: Client, name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
  const result: unknown = await client.callTool({ name, arguments: args });
  if (!isRecord(result)) throw new Error('tool result is not an object');
  const content: unknown = result['content'];
  const first: unknown = Array.isArray(content) ? content[0] : undefined;
  if (!isRecord(first) || first['type'] !== 'text' || typeof first['text'] !== 'string') {
    throw new Error(`tool ${name} returned no text content`);
  }
  return { text: first['text'], isError: result['isError'] === true };
}

/** A context on which every access fails with `reason` — thrown synchronously,
 *  so it escapes the tools' own `.catch()` fallbacks and reaches the registry.
 *  With `config`, `getConfig` answers it. */
function failingCtx(reason: unknown, config?: CostGoblinConfig): McpContext {
  const fail = (): never => { throw reason; };
  return {
    get dataDir(): string { throw reason; },
    get stateDir(): string { throw reason; },
    runQuery: fail,
    runPreparedQuery: fail,
    getConfig: config === undefined ? fail : () => Promise.resolve(config),
    getDimensions: fail,
    getQueryDimensions: fail,
    getCostScope: fail,
    getBudgets: fail,
    getAccountMap: fail,
    getAccountReverseMap: fail,
    getOrgAccountsPath: fail,
    materializedBase: { getSource: fail },
    warmup: fail,
    now: fail,
  };
}

/** Minimal valid arguments per tool; none passes a dateRange, so every tool
 *  touches the context before doing anything else. */
const TOOL_ARGS: readonly (readonly [name: string, args: Record<string, unknown>])[] = [
  ['get_cost_overview', {}],
  ['list_dimensions', {}],
  ['get_filter_values', { dimensionId: 'service' }],
  ['query_costs', { groupBy: 'service' }],
  ['query_daily_costs', {}],
  ['get_spend_forecast', {}],
  ['get_budgets', {}],
  ['query_trends', { groupBy: 'service' }],
  ['query_entity_detail', { entity: 'Amazon S3', dimension: 'service' }],
  ['query_missing_tags', { tagDimension: 'tag_team' }],
  ['explore_data', {}],
  ['run_sql', { sql: 'SELECT service FROM costs' }],
  ['list_baselines', {}],
  ['get_baseline_drift', { id: 'b1' }],
  ['list_savings_recommendations', {}],
];

describe('plugin tool lists', () => {
  it('name each tool once across the plugins', () => {
    const names = PLUGIN_TOOLS.map(tool => tool.name);
    expect(names).toHaveLength(new Set(names).size);
  });

  it('give each tool the requirement of the plugin it belongs to, and none where the plugin has none', () => {
    for (const id of PLUGIN_IDS) {
      for (const tool of PLUGIN_TOOLSETS[id] ?? []) expect(tool.requires, tool.name).toBe(PLUGINS[id].requires);
    }
  });

  it('list the cost tools first, with the overview that tells a client to start there', () => {
    expect(PLUGIN_TOOLS[0]?.name).toBe('get_cost_overview');
  });

  it('declare the requirement of the tools that need one, and of no other', () => {
    expect(PLUGIN_TOOLS.filter(tool => tool.requires !== undefined).map(tool => tool.name)).toEqual(['list_savings_recommendations']);
  });
});

describe('registerTools with the workspace\'s plugins', () => {
  async function listedTools(plugins: Parameters<typeof registerTools>[2]): Promise<string[]> {
    const server = new McpServer({ name: 'costgoblin', version: 'test' }, { capabilities: { tools: {} } });
    registerTools(server, failingCtx(new Error('unused')), plugins);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'tool-registry-test', version: '0.0.0' });
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    await client.close();
    await server.close();
    return tools.map(t => t.name);
  }

  it('lists no tool of a plugin that is off, and always the AI assistant\'s own', async () => {
    const plugins = resolvePluginStatuses({ budgets: false, forecast: false, 'ai-assistant': false }, workspaceCapabilities(['gcp']));
    const names = await listedTools(plugins);
    expect(names).not.toContain('get_budgets');
    expect(names).not.toContain('get_spend_forecast');
    expect(names).not.toContain('list_savings_recommendations');
    expect(names).toContain('get_cost_overview');
    expect(names).toContain('run_sql');
    expect(names).toContain('query_trends');
  });

  it('lists every tool when the plugins are not known', async () => {
    expect(await listedTools(null)).toHaveLength(PLUGIN_TOOLS.length);
  });
});

describe('registerTools error handling', () => {
  it('registers exactly the tools the error cases cover', async () => {
    const conn = await connect(failingCtx(new Error('unused')));
    const { tools } = await conn.client.listTools();
    expect(tools.map(t => t.name).sort((a, b) => a.localeCompare(b)))
      .toEqual(TOOL_ARGS.map(([name]) => name).sort((a, b) => a.localeCompare(b)));
    await conn.close();
  });

  describe.each([
    ['an Error', new Error('workspace state is unavailable'), 'Error: workspace state is unavailable'],
    ['a thrown string', 'plain failure', 'Error: plain failure'],
    ['a thrown number', 503, 'Error: 503'],
  ])('when the context throws %s', (_label, reason, expected) => {
    let conn: Connection;
    beforeAll(async () => {
      conn = await connect(failingCtx(reason));
    });
    afterAll(async () => {
      await conn.close();
    });

    it.each(TOOL_ARGS)('%s returns an error result with the message', async (name, args) => {
      expect(await callTool(conn.client, name, args)).toEqual({ text: expected, isError: true });
    });
  });

  it('puts a multi-line error message on one line', async () => {
    const conn = await connect(failingCtx(new Error('first line\n## Forged heading')));
    const outcome = await callTool(conn.client, 'list_dimensions', {});
    expect(outcome.isError).toBe(true);
    expect(outcome.text).toBe('Error: first line\\n## Forged heading');
    await conn.close();
  });
});

describe('registerTools baseline tools', () => {
  let stateDir: string;
  let conn: Connection;

  beforeAll(async () => {
    stateDir = await mkdtemp(join(tmpdir(), 'cg-mcp-registry-'));
    const unused = (): never => { throw new Error('not used by the baseline tools'); };
    conn = await connect({
      dataDir: stateDir,
      stateDir,
      runQuery: unused,
      runPreparedQuery: unused,
      getConfig: unused,
      getDimensions: unused,
      getQueryDimensions: unused,
      getCostScope: unused,
      getAccountMap: unused,
      getAccountReverseMap: unused,
      getOrgAccountsPath: unused,
      materializedBase: { getSource: () => undefined },
      warmup: () => Promise.resolve(),
      now: () => Date.UTC(2026, 2, 1),
    });
  });

  afterAll(async () => {
    await conn.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  it('list_baselines answers from the state dir', async () => {
    expect(await callTool(conn.client, 'list_baselines', { status: 'actionable', limit: 5, format: 'json' })).toEqual({
      text: 'No baselines found. They are discovered after a sync; ask the user to open the Baselines page and Recompute.',
      isError: false,
    });
  });

  it('get_baseline_drift passes its arguments through', async () => {
    expect(await callTool(conn.client, 'get_baseline_drift', { match: 'rds' })).toEqual({
      text: 'No matching baseline. Use list_baselines to see available scopes.',
      isError: false,
    });
  });

  it('list_baselines rejects a status outside the schema before the tool runs', async () => {
    const outcome = await callTool(conn.client, 'list_baselines', { status: 'acting' });
    expect(outcome.isError).toBe(true);
    expect(outcome.text).toMatch(/status/);
  });
});

describe('registerTools source requirements', () => {
  const tier = { bucket: asBucketPath('s3://bucket/path'), retentionDays: 365 };
  const GCP: ProviderConfig = { name: asProviderName('gcp-main'), type: 'gcp', sync: { daily: tier, intervalMinutes: 60 } };
  const AWS: ProviderConfig = { name: asProviderName('aws-main'), type: 'aws', credentialsProfile: 'default', sync: { daily: tier, intervalMinutes: 60 } };

  /** A context whose config holds `providers`, and on which everything else
   *  fails: a tool that runs reaches the failure, one that answers with its
   *  reason doesn't. */
  function sourcesCtx(providers: readonly ProviderConfig[]): McpContext {
    const config: CostGoblinConfig = { providers, defaults: { periodDays: 30, costMetric: 'unblended', lagDays: 1 } };
    return failingCtx(new Error('the tool ran'), config);
  }

  it('list_savings_recommendations answers with the reason on a Google Cloud workspace, without running', async () => {
    const conn = await connect(sourcesCtx([GCP]));
    const outcome = await callTool(conn.client, 'list_savings_recommendations', {});
    expect(outcome).toEqual({
      text: 'Not available for this workspace\'s billing source. Savings recommendations come from AWS Cost Optimization Hub, and this workspace\'s billing source has no such export.',
      isError: false,
    });
    await conn.close();
  });

  it('list_savings_recommendations runs on an AWS workspace, and on one that mixes AWS in', async () => {
    for (const providers of [[AWS], [GCP, AWS]]) {
      const conn = await connect(sourcesCtx(providers));
      expect(await callTool(conn.client, 'list_savings_recommendations', {})).toEqual({ text: 'Error: the tool ran', isError: true });
      await conn.close();
    }
  });

  it('lists list_savings_recommendations on a Google Cloud workspace too', async () => {
    const conn = await connect(sourcesCtx([GCP]));
    const { tools } = await conn.client.listTools();
    expect(tools.map(t => t.name)).toContain('list_savings_recommendations');
    await conn.close();
  });
});
