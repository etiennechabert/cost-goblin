import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadPluginChoices, loadPluginsFile } from '../config/loader.js';
import { pluginChoicesToYaml } from '../config/plugins-serialize.js';
import { validatePluginChoices, validatePluginsFile } from '../config/plugins-validator.js';
import { ConfigValidationError } from '../config/validator.js';
import { widgetPlugin, WIDGET_TYPES } from '../dashboards/widget-specs.js';
import { ALWAYS_ON_GROUP, groupByPluginGroup, pluginGroup, pluginGroups } from '../plugins/groups.js';
import { PLUGIN_IDS, isPluginId } from '../plugins/ids.js';
import { PLUGINS } from '../plugins/manifest.js';
import { pluginSwitchRefusal, resolvePluginStatuses, withPluginChoice } from '../plugins/state.js';
import type { Capability } from '../sources/capabilities.js';
import { SOURCE_CAPABILITIES, workspaceCapabilities } from '../sources/capabilities.js';

const AWS = workspaceCapabilities(['aws']);
const GCP = workspaceCapabilities(['gcp']);
const FOCUS = workspaceCapabilities(['focus']);
const NO_SOURCE = workspaceCapabilities([]);

describe('the plugin manifest', () => {
  it('lists each plugin under its own id', () => {
    for (const id of PLUGIN_IDS) expect(PLUGINS[id].id).toBe(id);
    expect(Object.keys(PLUGINS)).toEqual([...PLUGIN_IDS]);
  });

  it('keeps only Dashboards always on, and the AI assistant off by default', () => {
    expect(PLUGIN_IDS.filter(id => PLUGINS[id].alwaysOn === true)).toEqual(['dashboards']);
    expect(PLUGIN_IDS.filter(id => !PLUGINS[id].defaultOn)).toEqual(['ai-assistant']);
  });

  it('knows its ids, and nothing else', () => {
    expect(isPluginId('budgets')).toBe(true);
    expect(isPluginId('Budgets')).toBe(false);
    expect(isPluginId('__proto__')).toBe(false);
  });

  it('gives the baseline widget to its plugin, and the rest, the burndown included, to Dashboards', () => {
    expect(widgetPlugin('baseline')).toBe('baselines');
    expect(widgetPlugin('burndown')).toBe('dashboards');
    expect(WIDGET_TYPES.filter(type => type !== 'baseline').every(type => widgetPlugin(type) === 'dashboards')).toBe(true);
  });
});

describe('plugin groups', () => {
  it('lists the plugins always on, then every source, then AWS only', () => {
    expect(pluginGroups().map(({ group, ids }) => [group.label, group.tone, ids])).toEqual([
      ['Always on', 'core', ['dashboards']],
      ['Every billing source', 'all', ['explorer', 'trends', 'digest', 'budgets', 'baselines', 'tags', 'ai-assistant']],
      ['AWS only', 'source-aws', ['commitments', 'findings']],
    ]);
  });

  it('puts every plugin in exactly one group', () => {
    const byName = (a: string, b: string) => a.localeCompare(b);
    expect([...pluginGroups().flatMap(({ ids }) => ids)].sort(byName)).toEqual([...PLUGIN_IDS].sort(byName));
  });

  const withoutRequirement = PLUGINS.explorer;
  const needsLines = PLUGINS.commitments;
  const table = (fed: readonly ('aws' | 'gcp' | 'focus')[]) => ({
    aws: new Set<Capability>(fed.includes('aws') ? ['commitmentLines'] : []),
    gcp: new Set<Capability>(fed.includes('gcp') ? ['commitmentLines'] : []),
    focus: new Set<Capability>(fed.includes('focus') ? ['commitmentLines'] : []),
  });

  it('names a group several sources feed after each of them, in a shared color, after the one-source groups', () => {
    const group = pluginGroup(needsLines, table(['gcp', 'focus']));
    expect(group).toEqual({ key: 'gcp+focus', label: 'Google Cloud, Azure and other FOCUS files', rank: 2, tone: 'vendors' });
    expect(pluginGroup(needsLines, table(['focus']))).toEqual({ key: 'focus', label: 'Azure and other FOCUS files only', rank: 3, tone: 'source-focus' });
    expect(pluginGroup(withoutRequirement, table([])).key).toBe('all');
    expect(pluginGroup(PLUGINS.dashboards, table([]))).toBe(ALWAYS_ON_GROUP);
  });

  it('refuses a plugin no source can feed', () => {
    expect(() => pluginGroup(needsLines, table([]))).toThrow("No billing source can feed the plugin 'commitments'");
  });

  it('orders groups of one rank by the sources they name, and keeps the given order inside a group', () => {
    const items = [
      { id: 'f', group: pluginGroup(needsLines, table(['focus'])) },
      { id: 'g', group: pluginGroup(needsLines, table(['gcp'])) },
      { id: 'x', group: pluginGroup(withoutRequirement, table(['aws'])) },
      { id: 'a', group: pluginGroup(needsLines, table(['aws'])) },
      { id: 'g2', group: pluginGroup(needsLines, table(['gcp'])) },
      { id: 'd', group: ALWAYS_ON_GROUP },
    ];
    expect(groupByPluginGroup(items).map(({ group, items: members }) => [group.key, members.map(m => m.id)])).toEqual([
      ['always', ['d']],
      ['all', ['x']],
      ['aws', ['a']],
      ['gcp', ['g', 'g2']],
      ['focus', ['f']],
    ]);
  });

  it('reads the real source capabilities by default', () => {
    expect(pluginGroup(needsLines)).toEqual(pluginGroup(needsLines, SOURCE_CAPABILITIES));
  });
});

describe('resolvePluginStatuses', () => {
  it('runs every plugin in its default state when nothing is chosen', () => {
    const statuses = resolvePluginStatuses({}, AWS);
    expect(statuses.dashboards).toEqual({ status: 'on', locked: true });
    expect(statuses.budgets).toEqual({ status: 'on', locked: false });
    expect(statuses.findings).toEqual({ status: 'on', locked: false });
    expect(statuses['ai-assistant']).toEqual({ status: 'off' });
  });

  it('holds back what the source cannot serve, whatever is chosen', () => {
    const gcp = resolvePluginStatuses({ commitments: true, findings: true }, GCP);
    expect(gcp.commitments).toEqual({ status: 'unavailable', reason: expect.stringContaining('committed use discounts') });
    expect(gcp.findings).toEqual({ status: 'unavailable', reason: expect.stringContaining('Cost Optimization Hub') });
    expect(gcp.trends).toEqual({ status: 'on', locked: false });

    const focus = resolvePluginStatuses({ commitments: true }, FOCUS);
    expect(focus.commitments).toEqual({ status: 'unavailable', reason: expect.stringContaining('AWS savings plan and reservation lines only') });
    expect(focus.findings.status).toBe('unavailable');

    expect(resolvePluginStatuses({}, NO_SOURCE).commitments.status).toBe('unavailable');
  });

  it('turns a plugin off when chosen, except one that is always on', () => {
    const statuses = resolvePluginStatuses({ trends: false, dashboards: false, 'ai-assistant': true }, AWS);
    expect(statuses.trends).toEqual({ status: 'off' });
    expect(statuses.dashboards).toEqual({ status: 'on', locked: true });
    expect(statuses['ai-assistant']).toEqual({ status: 'on', locked: false });
  });
});

describe('withPluginChoice', () => {
  it('sets the one choice and keeps the others, in the manifest order', () => {
    expect(Object.keys(withPluginChoice({ tags: false, trends: false }, 'digest', false))).toEqual(['trends', 'digest', 'tags']);
    expect(withPluginChoice({ budgets: false, tags: false }, 'budgets', true)).toEqual({ budgets: true, tags: false });
  });
});

describe('pluginSwitchRefusal', () => {
  it('refuses a plugin the source cannot serve, and one that is always on', () => {
    expect(pluginSwitchRefusal('findings', true, GCP)).toMatch(/^Findings can't be turned on in this workspace: /);
    expect(pluginSwitchRefusal('findings', false, GCP)).toMatch(/^Findings isn't available in this workspace, so it has no switch: /);
    expect(pluginSwitchRefusal('dashboards', false, AWS)).toBe('Dashboards is always on.');
    expect(pluginSwitchRefusal('findings', true, AWS)).toBeNull();
    expect(pluginSwitchRefusal('findings', false, AWS)).toBeNull();
  });
});

describe('plugins.yaml', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  async function file(content: string | null): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'cg-plugins-'));
    dirs.push(dir);
    const path = join(dir, 'plugins.yaml');
    if (content !== null) await writeFile(path, content);
    return path;
  }

  it('reads no file, an empty file and an empty section as no choices', async () => {
    expect(await loadPluginChoices(await file(null))).toEqual({});
    expect(await loadPluginChoices(await file(''))).toEqual({});
    expect(await loadPluginChoices(await file('plugins:\n'))).toEqual({});
  });

  it('reads the choices, and sets aside the ones for plugins this version does not know', async () => {
    const path = await file('plugins:\n  findings: false\n  later-plugin: true\n  __proto__: true\n  odd key: false\n  ai-assistant: true\n');
    expect(await loadPluginChoices(path)).toEqual({ 'ai-assistant': true, findings: false });
    expect((await loadPluginsFile(path)).others).toEqual([['later-plugin', true]]);
  });

  it('sets aside the choice of the retired Forecast plugin, and keeps it when it writes the file', async () => {
    const path = await file('plugins:\n  forecast: false\n  budgets: true\n');
    const stored = await loadPluginsFile(path);
    expect(stored).toEqual({ choices: { budgets: true }, others: [['forecast', false]] });
    expect(resolvePluginStatuses(stored.choices, AWS).budgets).toEqual({ status: 'on', locked: false });
    expect(pluginChoicesToYaml(withPluginChoice(stored.choices, 'trends', false), stored.others))
      .toEqual({ plugins: { trends: false, budgets: true, forecast: false } });
  });

  it('refuses a value that is not true or false, and a section that is not a map', () => {
    expect(() => validatePluginChoices({ plugins: { findings: 'no' } })).toThrow(new ConfigValidationError('plugins.findings must be true or false'));
    expect(() => validatePluginChoices({ plugins: ['findings'] })).toThrow(ConfigValidationError);
  });

  it('writes the choices in the manifest order, then the ones set aside, and reads them back', () => {
    const yaml = pluginChoicesToYaml({ tags: false, trends: true }, [['later-plugin', true]]);
    expect(Object.keys(yaml.plugins)).toEqual(['trends', 'tags', 'later-plugin']);
    expect(validatePluginsFile(yaml)).toEqual({ choices: { trends: true, tags: false }, others: [['later-plugin', true]] });
  });
});
