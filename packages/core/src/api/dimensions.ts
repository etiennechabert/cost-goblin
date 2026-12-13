import type { AliasSuggestion } from '../normalize/similarity.js';
import type { RollupGrainEstimate } from '../rollup/estimator.js';
import type { ColumnValuesPreview } from '../types/api.js';
import type { DimensionsConfig, NormalizationRule } from '../types/config.js';
import type { ChannelMap } from './channel-map.js';

/** Dimensions: dimensions.yaml, the editor's previews, and alias suggestions. */
export interface DimensionsApi {
  discoverTagKeys(): Promise<{ tags: { key: string; sampleValues: string[]; rowCount: number; distinctCount: number; coveragePct: number }[]; samplePeriod: string }>;
  /** Preview of a built-in column's values for the dimension editor. The
   *  main process rejects `nameStripPatterns` beyond the caps in
   *  `strip-pattern-limits.ts`, and reports patterns it could not apply in
   *  `stripIssues`. */
  discoverColumnValues(field: string, opts?: { useOrgAccounts?: boolean; accountNameFromTag?: string; nameStripPatterns?: readonly string[]; normalize?: NormalizationRule; useRegionNames?: boolean; maxLength?: number }): Promise<ColumnValuesPreview>;
  getDimensionsConfig(): Promise<DimensionsConfig>;
  saveDimensionsConfig(config: DimensionsConfig): Promise<void>;
  /** Estimate the rollup cost/benefit of a candidate dimensions config before
   *  committing the (background) re-roll: directional size/compression/rebuild
   *  bands plus per-dimension raw-only flags (rollup design §8). Probes a recent
   *  month, so it needs data on disk — returns an empty estimate otherwise. */
  estimateRollupGrain(candidate: DimensionsConfig): Promise<RollupGrainEstimate>;
  getAliasSuggestions(tagName: string): Promise<AliasSuggestion[]>;
  dismissSuggestion(tagName: string, canonical: string, aliases: readonly string[]): Promise<void>;
  acceptSuggestion(tagName: string, canonical: string, aliases: readonly string[]): Promise<void>;
}

export const dimensionsChannels = {
  discoverTagKeys: { channel: 'dimensions:discover-tags', args: 0 },
  discoverColumnValues: { channel: 'dimensions:discover-column-values', args: 2 },
  getDimensionsConfig: { channel: 'dimensions:get-config', args: 0 },
  saveDimensionsConfig: { channel: 'dimensions:save-config', args: 1 },
  estimateRollupGrain: { channel: 'dimensions:estimate-rollup-grain', args: 1 },
  getAliasSuggestions: { channel: 'dimensions:get-alias-suggestions', args: 1 },
  dismissSuggestion: { channel: 'dimensions:dismiss-suggestion', args: 3 },
  acceptSuggestion: { channel: 'dimensions:accept-suggestion', args: 3 },
} satisfies ChannelMap<DimensionsApi>;
