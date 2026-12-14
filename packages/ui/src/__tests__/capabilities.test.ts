import { describe, expect, it } from 'vitest';
import { COMMITMENTS_REQUIREMENT, workspaceCapabilities } from '@costgoblin/core/browser';
import { checkRequirement, type CapabilityState } from '../plugins/capabilities.js';

const LOADING: CapabilityState = { status: 'loading' };

const ready = (...types: Parameters<typeof workspaceCapabilities>[0]): CapabilityState =>
  ({ status: 'ready', capabilities: workspaceCapabilities(types), sourceNames: types.map(String) });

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
