import { describe, expect, it } from 'vitest';
import { COST_API_CHANNELS } from '@costgoblin/core/api';
import { bridge, type Invoke } from '../preload/bridge.js';

/** The preload builds each plain CostApi method from its channel map entry
 *  (preload/bridge.ts): one `invoke` of its channel, passing exactly the
 *  arguments the method declares. */

function recordingInvoke(): { invoke: Invoke; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const invoke: Invoke = (channel, ...args) => {
    calls.push([channel, ...args]);
    return Promise.reject(new Error('recorded'));
  };
  return { invoke, calls };
}

describe('bridge', () => {
  it('invokes the entry\'s channel with the caller\'s arguments', async () => {
    const { invoke, calls } = recordingInvoke();
    const methods = bridge(invoke, { saveBudgets: { channel: 'budgets:save', args: 1 } });
    await expect(methods.saveBudgets({ budgets: [] })).rejects.toThrow('recorded');
    expect(calls).toEqual([['budgets:save', { budgets: [] }]]);
  });

  it('passes an omitted optional argument as undefined, as a hand-written bridge did', async () => {
    const { invoke, calls } = recordingInvoke();
    const methods = bridge(invoke, { deleteLocalPeriod: { channel: 'data:delete-period', args: 3 } });
    await expect(methods.deleteLocalPeriod('2026-01')).rejects.toThrow();
    expect(calls).toEqual([['data:delete-period', '2026-01', undefined, undefined]]);
  });

  it('passes nothing past the declared arguments: a click event handed to onClick stays behind', async () => {
    const { invoke, calls } = recordingInvoke();
    const methods = bridge(invoke, { openDataFolder: { channel: 'data:open-folder', args: 0 } });
    await expect(methods.openDataFolder({ type: 'click' })).rejects.toThrow();
    expect(calls).toEqual([['data:open-folder']]);
  });

  it('builds a function for every method the CostApi channel maps name', () => {
    const { invoke } = recordingInvoke();
    const methods = bridge(invoke, COST_API_CHANNELS);
    expect(Object.keys(methods).sort((a, b) => a.localeCompare(b)))
      .toEqual(Object.keys(COST_API_CHANNELS).sort((a, b) => a.localeCompare(b)));
    for (const method of Object.values(methods)) expect(typeof method).toBe('function');
  });
});
