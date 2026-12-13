import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { COST_API_BRIDGE_ONLY, COST_API_CHANNELS } from '@costgoblin/core/api';
import { registerAppHandlers } from '../main/ipc.js';
import { createHarness, type Harness } from './helpers/ipc-harness.js';

/** The preload bridges every CostApi method onto the channel its plugin's
 *  channel map names, and the main process registers its handlers in the
 *  handler modules. Nothing ties the two strings together but this test: a
 *  channel either side renames or forgets fails it. */

vi.mock('electron', async () => (await import('./helpers/electron-fake.js')).fakeElectronModule);
vi.mock('@sentry/electron/main', async () => (await import('./helpers/electron-fake.js')).fakeSentryModule);

/** Channels the handler modules register for the preload's other bridges
 *  (`costgoblinBaselines`, `costgoblinRollup`, `costgoblinEngine`,
 *  `costgoblinDebug`), which are written by hand. */
const OTHER_BRIDGE_CHANNELS = [
  'baselines:status',
  'debug:clear-query-log',
  'debug:get-branch-pr',
  'debug:get-git-branch',
  'debug:get-memory-mb',
  'debug:get-query-log',
  'debug:run-explain',
  'engine:get-status',
  'engine:restart',
  'engine:resume-rollup-builds',
  'rollup:get-stats',
  'rollup:get-status',
];

/** Registered, and called by no bridge. */
const UNBRIDGED_CHANNELS = ['debug:materialized-status'];

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

const mappedChannels = Object.values(COST_API_CHANNELS).map(entry => entry.channel);
const bridgeOnlyChannels = Object.values(COST_API_BRIDGE_ONLY).flatMap(entry => entry.invokes);

describe('CostApi channel maps', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
    registerAppHandlers(h.app);
  });

  afterAll(async () => {
    await h.dispose();
  });

  it('name each channel once', () => {
    expect(mappedChannels).toHaveLength(new Set(mappedChannels).size);
  });

  it('name only channels a handler module registers', () => {
    const registered = new Set(h.ipc.channels());
    expect([...mappedChannels, ...bridgeOnlyChannels].filter(channel => !registered.has(channel))).toEqual([]);
  });

  it('cover every channel the handler modules register, with the other bridges', () => {
    expect(h.ipc.channels()).toEqual(sorted([
      ...mappedChannels,
      ...bridgeOnlyChannels,
      ...OTHER_BRIDGE_CHANNELS,
      ...UNBRIDGED_CHANNELS,
    ]));
  });
});
