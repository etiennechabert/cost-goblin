import type { SavingsPreferences, SavingsPreferencesUpdate } from '../types/api.js';
import type { SavingsResult } from '../types/query.js';
import type { ChannelMap } from './channel-map.js';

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
