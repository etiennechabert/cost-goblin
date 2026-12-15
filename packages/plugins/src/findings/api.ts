// The Findings plugin's contract with the renderer. Pure data and types: the
// sandboxed preload bundles this file through `@costgoblin/core/api`.
import type { ChannelMap } from '@costgoblin/core/api';
import type { SavingsPreferences, SavingsPreferencesUpdate, SavingsResult } from '@costgoblin/core';

/** The findings plugin: Cost Optimization Hub savings and how the page counts
 *  them. */
export interface FindingsApi {
  querySavings(): Promise<SavingsResult>;
  getSavingsPreferences(): Promise<SavingsPreferences>;
  saveSavingsPreferences(prefs: SavingsPreferencesUpdate): Promise<void>;
}

export const findingsChannels = {
  querySavings: { channel: 'query:savings', args: 0 },
  getSavingsPreferences: { channel: 'savings:get-preferences', args: 0 },
  saveSavingsPreferences: { channel: 'savings:save-preferences', args: 1 },
} satisfies ChannelMap<FindingsApi>;
