import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeveralSourcesError } from '@costgoblin/core';
import { adaptAppContext } from '../main/mcp.js';
import { createHarness, FIXTURE_AWS_PROVIDER, FIXTURE_GCP_PROVIDER, type FixtureConfigSet, type Harness } from './helpers/ipc-harness.js';

/** The context the desktop hands its MCP server: what the tools that read
 *  the config, rather than the billing files, are told. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);

const harnesses: Harness[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
});

async function mcpApp(config: FixtureConfigSet): Promise<Harness> {
  const h = await createHarness({ config, data: 'none' });
  harnesses.push(h);
  return h;
}

describe('adaptAppContext', () => {
  it('gives the tools the workspace config', async () => {
    const h = await mcpApp('single');
    const config = await adaptAppContext(h.app, h.db).getConfig();
    expect(config.providers.map(p => String(p.name))).toEqual([FIXTURE_AWS_PROVIDER]);
  });

  it('refuses a workspace that lists several sources, naming them', async () => {
    const h = await mcpApp('multi');
    const config = adaptAppContext(h.app, h.db).getConfig();
    await expect(config).rejects.toBeInstanceOf(SeveralSourcesError);
    await expect(config).rejects.toThrow(`(${FIXTURE_AWS_PROVIDER}, ${FIXTURE_GCP_PROVIDER})`);
  });
});
