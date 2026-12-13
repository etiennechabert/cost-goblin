import type { AccountMappingStatus, OrgSyncProgress, OrgSyncResult } from '../types/api.js';
import type { ChannelMap } from './channel-map.js';

/** The AWS Organizations side sync: account names, tags and region names. */
export interface OrgApi {
  getAccountMapping(): Promise<AccountMappingStatus>;
  /** Runs the AWS Organizations side sync with `profile`'s credentials and
   *  stores the result under `providerName` (defaults to the first
   *  configured provider). Results from every provider are merged into the
   *  account-name/tag lookups the queries consume. */
  syncOrgAccounts(profile: string, providerName?: string): Promise<OrgSyncResult>;
  getOrgSyncResult(): Promise<OrgSyncResult | null>;
  getOrgSyncProgress(): Promise<OrgSyncProgress | null>;
  /** Region-name cache info (count of resolved long-names + last sync time +
   *  the full per-region metadata map so the UI can display it in an expanded
   *  view).
   *  Populated as a side-effect of syncOrgAccounts. Returns null when no
   *  sync has ever been attempted; when the SSM step failed, returns
   *  count=0 with lastError set so the UI can explain why. */
  getRegionNamesInfo(): Promise<{ count: number; syncedAt: string; lastError: string | null; regions: Record<string, { longName: string; country: string; continent: string }> } | null>;
  /** Delete every file produced by the AWS Org sync (accounts, account-tag
   *  lookup, region-name cache). Idempotent. */
  clearOrgData(): Promise<void>;
  /** Re-fetch only the SSM region-name cache, without re-running the slow
   *  per-account org sync. Surfaces errors directly to the caller. */
  syncRegionNames(profile: string): Promise<{ count: number; syncedAt: string }>;
}

export const orgChannels = {
  getAccountMapping: { channel: 'data:account-mapping', args: 0 },
  syncOrgAccounts: { channel: 'org:sync-accounts', args: 2 },
  getOrgSyncResult: { channel: 'org:get-result', args: 0 },
  getOrgSyncProgress: { channel: 'org:get-progress', args: 0 },
  getRegionNamesInfo: { channel: 'org:get-region-names-info', args: 0 },
  clearOrgData: { channel: 'org:clear-data', args: 0 },
  syncRegionNames: { channel: 'ssm:sync-region-names', args: 1 },
} satisfies ChannelMap<OrgApi>;
