import type { CostScopeConfig, CostScopePreviewRange, CostScopePreviewResult } from '../types/cost-scope.js';
import type { ChannelMap } from './channel-map.js';

/** Cost scope: cost-scope.yaml and its preview. */
export interface CostScopeApi {
  /** Writes the defaults only when cost-scope.yaml doesn't exist; one that
   *  fails to parse or validate is left as it is and the call rejects with
   *  why. Every cost query rejects the same way until it loads, rather than
   *  run without the user's metric and exclusion rules. */
  getCostScope(): Promise<CostScopeConfig>;
  saveCostScope(config: CostScopeConfig): Promise<void>;
  /** Exclusion tallies, daily histogram and sample line items of `config`
   *  over `range` (the period picked on the Cost Scope preview). */
  previewCostScope(config: CostScopeConfig, range: CostScopePreviewRange): Promise<CostScopePreviewResult>;
  revealCostScopeFolder(): Promise<void>;
}

export const costScopeChannels = {
  getCostScope: { channel: 'cost-scope:get-config', args: 0 },
  saveCostScope: { channel: 'cost-scope:save-config', args: 1 },
  previewCostScope: { channel: 'cost-scope:preview', args: 2 },
  revealCostScopeFolder: { channel: 'cost-scope:reveal-folder', args: 0 },
} satisfies ChannelMap<CostScopeApi>;
