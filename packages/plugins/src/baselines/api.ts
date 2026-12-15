// The Baselines plugin's contract with the renderer. Pure data and types: the
// sandboxed preload bundles this file through `@costgoblin/core/api`.
import type { ChannelMap } from '@costgoblin/core/api';
import type {
  BaselineCreateInput,
  BaselineDetail,
  BaselineDriftRow,
  BaselineRecord,
  BaselinesConfigState,
  BaselinesDiscoveryConfig,
  BaselinesListParams,
  BaselinesListResult,
  BaselineSnapshot,
  BaselineUpdatePatch,
} from '@costgoblin/core';

/** The baselines plugin's part of `CostApi`. Named apart from `BaselinesApi`,
 *  the recompute status the preload exposes as `window.costgoblinBaselines`. */
export interface BaselinesCostApi {
  /** List baselines with filter/sort/paging; returns items plus the summed
   *  potential/realized over the filtered discovered partition. */
  listBaselines(params: BaselinesListParams): Promise<BaselinesListResult>;
  /** Full detail (record + stored daily history + snapshots) for one baseline. */
  getBaseline(id: string): Promise<BaselineDetail | null>;
  /** Pin a baseline for a scope. Rejects a duplicate normalized scope+basis. */
  createBaseline(input: BaselineCreateInput): Promise<BaselineRecord>;
  /** Atomic update: band edit + status change + note, with auto-summary. */
  updateBaseline(id: string, patch: BaselineUpdatePatch): Promise<BaselineRecord | null>;
  deleteBaseline(id: string): Promise<void>;
  /** Re-discover + recompute all baselines. `startFresh` replaces every
   *  discovered baseline (incl. user-edited) with a fresh discovery; otherwise
   *  untouched orphans are pruned and edited ones preserved. A baseline is
   *  rewritten only from data the run read: one whose data can't be read is
   *  left as it was. When discovery can't run (no data in the lookback, no
   *  grain), a start-fresh run wipes nothing and fails, as does a run that
   *  could refresh nothing: the status channel says why. */
  recomputeBaselines(opts?: { readonly startFresh?: boolean }): Promise<void>;
  /** Point-in-time snapshot history for a baseline (for trend analysis). */
  getBaselineSnapshots(id: string): Promise<readonly BaselineSnapshot[]>;
  /** "What changed" breakdown: contribution by a child dimension, trailing vs
   *  band window. */
  getBaselineDrift(id: string, childDimension: string): Promise<readonly BaselineDriftRow[]>;
  getBaselinesConfig(): Promise<BaselinesConfigState>;
  setBaselinesConfig(config: BaselinesDiscoveryConfig): Promise<BaselinesConfigState>;
  resetBaselinesConfig(): Promise<BaselinesConfigState>;
}

export const baselinesChannels = {
  listBaselines: { channel: 'baselines:list', args: 1 },
  getBaseline: { channel: 'baselines:get', args: 1 },
  createBaseline: { channel: 'baselines:create', args: 1 },
  updateBaseline: { channel: 'baselines:update', args: 2 },
  deleteBaseline: { channel: 'baselines:delete', args: 1 },
  recomputeBaselines: { channel: 'baselines:recompute', args: 1 },
  getBaselineSnapshots: { channel: 'baselines:snapshots', args: 1 },
  getBaselineDrift: { channel: 'baselines:drift', args: 2 },
  getBaselinesConfig: { channel: 'baselines:get-config', args: 0 },
  setBaselinesConfig: { channel: 'baselines:set-config', args: 1 },
  resetBaselinesConfig: { channel: 'baselines:reset-config', args: 0 },
} satisfies ChannelMap<BaselinesCostApi>;
