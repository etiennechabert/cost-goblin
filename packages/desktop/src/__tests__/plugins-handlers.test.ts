import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { registerPluginsHandlers } from '../main/handlers/plugins.js';
import { configYaml, createHarness, gcpProviderYaml, type Harness } from './helpers/ipc-harness.js';

/** The plugins channels end to end: plugins.yaml in the workspace's config
 *  dir, read against the workspace's source. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);

const harnesses: Harness[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
});

async function pluginsApp(): Promise<Harness> {
  const h = await createHarness({ data: 'none' });
  registerPluginsHandlers(h.app);
  harnesses.push(h);
  return h;
}

const pluginsFile = (h: Harness): string => join(h.ws.configDir, 'plugins.yaml');

describe('plugins:get and plugins:set', () => {
  it('runs every plugin in its default state, and writes no file, until one is switched', async () => {
    const h = await pluginsApp();
    expect(await h.ipc.invoke('plugins:get')).toMatchObject({
      dashboards: { status: 'on', locked: true },
      findings: { status: 'on', locked: false },
      'ai-assistant': { status: 'off' },
    });
    expect(await readdir(h.ws.configDir)).not.toContain('plugins.yaml');
  });

  it('stores a switch in plugins.yaml, with the plugins it needs, and answers the new statuses', async () => {
    const h = await pluginsApp();
    await h.ipc.invoke('plugins:set', 'forecast', false);
    expect(await h.ipc.invoke('plugins:get')).toMatchObject({ forecast: { status: 'off' }, budgets: { status: 'blocked', by: 'forecast' } });

    const after = await h.ipc.invoke('plugins:set', 'budgets', true);
    expect(after).toMatchObject({ forecast: { status: 'on' }, budgets: { status: 'on' } });
    expect(parse(await readFile(pluginsFile(h), 'utf-8'))).toEqual({ plugins: { forecast: true, budgets: true } });
    expect((await readdir(h.ws.configDir)).filter(f => f.endsWith('.tmp'))).toEqual([]);
  });

  it('keeps every switch of several sent at once', async () => {
    const h = await pluginsApp();
    await Promise.all([
      h.ipc.invoke('plugins:set', 'trends', false),
      h.ipc.invoke('plugins:set', 'digest', false),
      h.ipc.invoke('plugins:set', 'explorer', false),
    ]);
    expect(parse(await readFile(pluginsFile(h), 'utf-8'))).toEqual({ plugins: { explorer: false, trends: false, digest: false } });
  });

  it('refuses a plugin the source cannot serve, one that is always on, and what is not a plugin or a switch', async () => {
    const h = await pluginsApp();
    await writeFile(h.ws.configPath, configYaml(gcpProviderYaml('gcp-only')));
    h.app.invalidateConfig();
    await expect(h.ipc.invoke('plugins:set', 'findings', true)).rejects.toThrow(/^Findings can't be turned on in this workspace/);
    await expect(h.ipc.invoke('plugins:set', 'dashboards', false)).rejects.toThrow('Dashboards is always on.');
    await expect(h.ipc.invoke('plugins:set', 'nope', true)).rejects.toThrow('Unknown plugin: nope');
    await expect(h.ipc.invoke('plugins:set', 'trends', 'no')).rejects.toThrow('plugins:set needs true or false');
    expect(await readdir(h.ws.configDir)).not.toContain('plugins.yaml');
    expect(await h.ipc.invoke('plugins:get')).toMatchObject({ commitments: { status: 'unavailable' }, findings: { status: 'unavailable' } });
  });

  it('holds back plugins that need a source while the workspace has none', async () => {
    const h = await pluginsApp();
    await rm(h.ws.configPath);
    h.app.invalidateConfig();
    expect(await h.ipc.invoke('plugins:get')).toMatchObject({ commitments: { status: 'unavailable' }, trends: { status: 'on' } });
  });

  it('keeps the choices a newer version wrote for plugins this one does not know', async () => {
    const h = await pluginsApp();
    await writeFile(pluginsFile(h), 'plugins:\n  later-plugin: false\n');
    await h.ipc.invoke('plugins:set', 'trends', false);
    expect(parse(await readFile(pluginsFile(h), 'utf-8'))).toEqual({ plugins: { trends: false, 'later-plugin': false } });
  });

  it('reads and sets the AI assistant through the MCP server\'s own opt-in, never plugins.yaml', async () => {
    const h = await pluginsApp();
    const prefs = join(h.ws.stateDir, 'ui-preferences.json');
    await writeFile(prefs, JSON.stringify({ mcp: { enabled: true } }));
    // A stale entry in plugins.yaml is not what decides, and a switch drops it.
    await writeFile(pluginsFile(h), 'plugins:\n  ai-assistant: false\n');
    expect(await h.ipc.invoke('plugins:get')).toMatchObject({ 'ai-assistant': { status: 'on' } });

    expect(await h.ipc.invoke('plugins:set', 'ai-assistant', false)).toMatchObject({ 'ai-assistant': { status: 'off' } });
    expect(JSON.parse(await readFile(prefs, 'utf-8'))).toMatchObject({ mcp: { enabled: false } });
    await h.ipc.invoke('plugins:set', 'trends', false);
    expect(parse(await readFile(pluginsFile(h), 'utf-8'))).toEqual({ plugins: { trends: false } });
  });

  it('rejects on a plugins.yaml that does not load, and does not write over it', async () => {
    const h = await pluginsApp();
    await writeFile(pluginsFile(h), 'plugins:\n  trends: maybe\n');
    await expect(h.ipc.invoke('plugins:get')).rejects.toThrow('plugins.trends must be true or false');
    await expect(h.ipc.invoke('plugins:set', 'digest', false)).rejects.toThrow('plugins.trends must be true or false');
    expect(await readFile(pluginsFile(h), 'utf-8')).toBe('plugins:\n  trends: maybe\n');
  });
});
