import { describe, expect, it } from 'vitest';
import { COMMITMENTS_REQUIREMENT, PLUGINS, resolvePluginStatuses, workspaceCapabilities, type PluginChoices } from '@costgoblin/core/browser';
import { checkPlugin, checkRequirement, isPluginOffered, pluginOffReason, type CapabilityState } from '../plugins/capabilities.js';

const LOADING: CapabilityState = { status: 'loading' };

const ready = (...types: Parameters<typeof workspaceCapabilities>[0]): CapabilityState =>
  ({ status: 'ready', capabilities: workspaceCapabilities(types), sourceNames: types.map(String), plugins: null });

/** No plugin needs another in the manifest: this one has Budgets need Digest. */
const BUDGETS_NEEDS_DIGEST = { ...PLUGINS, budgets: { ...PLUGINS.budgets, dependsOn: ['digest' as const] } };

/** A workspace of one AWS source, with plugins.yaml holding `choices`. */
const awsWith = (choices: PluginChoices): CapabilityState => {
  const capabilities = workspaceCapabilities(['aws']);
  return { status: 'ready', capabilities, sourceNames: ['aws'], plugins: resolvePluginStatuses(choices, capabilities, BUDGETS_NEEDS_DIGEST) };
};

describe('checkRequirement', () => {
  it('is met for a feature with no requirement, whatever the sources', () => {
    expect(checkRequirement(ready('gcp'), undefined)).toEqual({ status: 'met' });
    expect(checkRequirement(LOADING, undefined)).toEqual({ status: 'met' });
  });

  it('waits while the sources are read', () => {
    expect(checkRequirement(LOADING, COMMITMENTS_REQUIREMENT)).toEqual({ status: 'loading' });
  });

  it('holds nothing back outside a shell', () => {
    expect(checkRequirement({ status: 'ungated' }, COMMITMENTS_REQUIREMENT)).toEqual({ status: 'met' });
  });

  it('is unmet with the plugin\'s reason when no source provides it', () => {
    const check = checkRequirement(ready('gcp'), COMMITMENTS_REQUIREMENT);
    expect(check.status).toBe('unmet');
    expect(check.status === 'unmet' ? check.reason : '').toMatch(/committed use discounts as credits/);
    expect(checkRequirement(ready('aws'), COMMITMENTS_REQUIREMENT)).toEqual({ status: 'met' });
  });
});

describe('checkPlugin', () => {
  it('is on outside a shell, and waits while the sources are read, unless nothing can turn it off', () => {
    expect(checkPlugin({ status: 'ungated' }, 'findings')).toEqual({ status: 'on' });
    expect(checkPlugin(LOADING, 'trends')).toEqual({ status: 'loading' });
    expect(checkPlugin(LOADING, 'dashboards')).toEqual({ status: 'on' });
  });

  it('follows the statuses the main process answered', () => {
    const state = awsWith({ trends: false, digest: false });
    expect(checkPlugin(state, 'trends')).toEqual({ status: 'off', blockedBy: null });
    expect(checkPlugin(state, 'budgets')).toEqual({ status: 'off', blockedBy: 'digest' });
    expect(checkPlugin(state, 'tags')).toEqual({ status: 'on' });
  });

  it('holds back only what the source cannot serve while plugins.yaml cannot be read', () => {
    expect(checkPlugin(ready('gcp'), 'commitments')).toEqual({ status: 'unmet', reason: expect.stringMatching(/committed use discounts/) });
    expect(checkPlugin(ready('gcp'), 'trends')).toEqual({ status: 'on' });
  });

  it('offers a plugin that is on, and every plugin while the sources are read', () => {
    expect(isPluginOffered(awsWith({ trends: false }), 'trends')).toBe(false);
    expect(isPluginOffered(ready('gcp'), 'findings')).toBe(false);
    expect(isPluginOffered(LOADING, 'trends')).toBe(true);
  });

  it('says how to turn a plugin back on', () => {
    expect(pluginOffReason('trends', null)).toBe('The Trends plugin is off. Turn it on in Settings › Plugins.');
    expect(pluginOffReason('budgets', 'digest')).toBe('The Budgets plugin needs Digest, which is off. Turn it on in Settings › Plugins.');
  });
});
