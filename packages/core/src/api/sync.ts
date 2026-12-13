import type { AutoSyncStatus, DataInventoryResult, DataTier, PruneResult } from '../types/api.js';
import type { SyncLogLevel, SyncLogLine, SyncStatus } from '../types/query.js';
import type { BridgeOnlyChannels, ChannelMap } from './channel-map.js';

/** Sync: downloading billing periods, the activity log, the local inventory,
 *  auto-sync and pruning. */
export interface SyncApi {
  /** `syncId` addresses one (provider, tier) sync: `'{providerName}:{tier}'`.
   *  The legacy tier-only ids ('default'|'hourly'|'cost-optimization') are
   *  still accepted and resolve against the first configured provider. */
  getSyncStatus(syncId?: string): Promise<SyncStatus>;
  /** Current backlog of the live sync/S3 activity log (main-process ring
   *  buffer, ephemeral — cleared on app restart). */
  getSyncLog(): Promise<readonly SyncLogLine[]>;
  /** Subscribe to new sync/S3 log lines as they're appended. Returns an
   *  unsubscribe fn. Pushed via IPC, so no polling. */
  subscribeSyncLog(listener: (line: SyncLogLine) => void): () => void;
  /** Append a renderer-originated line to the sync/S3 activity log — used by
   *  on-demand actions (manual Sync/Prune) to narrate the S3 check, which
   *  otherwise runs silently when there's nothing to download. */
  appendSyncLog(level: SyncLogLevel, message: string): Promise<void>;
  /** Empty the sync/S3 activity log ring buffer. */
  clearSyncLog(): Promise<void>;
  /** Inventory for one provider's tier. `providerName` defaults to the
   *  first configured provider. */
  getDataInventory(tier?: DataTier, providerName?: string): Promise<DataInventoryResult>;
  /** The same shape built from what is on disk alone: no remote listing and
   *  no credentials, so `periods` are the local ones and the remote totals
   *  are zero. */
  getLocalDataInventory(tier?: DataTier, providerName?: string): Promise<DataInventoryResult>;
  syncPeriods(files: readonly { key: string; contentHash: string; size: number }[], syncId?: string): Promise<{ filesDownloaded: number; rowsProcessed: number }>;
  cancelSync(syncId?: string): Promise<void>;
  deleteLocalPeriod(period: string, tier?: DataTier, providerName?: string): Promise<void>;
  openDataFolder(): Promise<void>;
  getAutoSyncEnabled(): Promise<boolean>;
  setAutoSyncEnabled(enabled: boolean): Promise<void>;
  /** Minimum minutes between auto-sync runs. Default: 24 × 60 (one day).
   *  Clamped server-side to [60, 7×24×60]. */
  getAutoSyncIntervalMinutes(): Promise<number>;
  setAutoSyncIntervalMinutes(minutes: number): Promise<void>;
  getAutoSyncStatus(): Promise<AutoSyncStatus>;
  /** Whether the scheduler automatically prunes out-of-retention local data on
   *  each run. Off by default. Shares the auto-sync scheduler — enabling it
   *  starts the scheduler even when auto-download is off. */
  getAutoPruneEnabled(): Promise<boolean>;
  setAutoPruneEnabled(enabled: boolean): Promise<void>;
  /** Delete every local billing period that has fallen outside its tier's
   *  retention window, across all configured tiers. Returns what was removed.
   *  Local-only — no S3 access required. */
  pruneNow(): Promise<PruneResult>;
}

export const syncChannels = {
  getSyncStatus: { channel: 'sync:status', args: 1 },
  getSyncLog: { channel: 'sync-log:get', args: 0 },
  appendSyncLog: { channel: 'sync-log:record', args: 2 },
  clearSyncLog: { channel: 'sync-log:clear', args: 0 },
  getDataInventory: { channel: 'data:inventory', args: 2 },
  getLocalDataInventory: { channel: 'data:local-inventory', args: 2 },
  syncPeriods: { channel: 'data:sync-periods', args: 2 },
  cancelSync: { channel: 'data:cancel-sync', args: 1 },
  deleteLocalPeriod: { channel: 'data:delete-period', args: 3 },
  openDataFolder: { channel: 'data:open-folder', args: 0 },
  getAutoSyncEnabled: { channel: 'auto-sync:get-enabled', args: 0 },
  setAutoSyncEnabled: { channel: 'auto-sync:set-enabled', args: 1 },
  getAutoSyncIntervalMinutes: { channel: 'auto-sync:get-interval', args: 0 },
  setAutoSyncIntervalMinutes: { channel: 'auto-sync:set-interval', args: 1 },
  getAutoSyncStatus: { channel: 'auto-sync:get-status', args: 0 },
  getAutoPruneEnabled: { channel: 'auto-prune:get-enabled', args: 0 },
  setAutoPruneEnabled: { channel: 'auto-prune:set-enabled', args: 1 },
  pruneNow: { channel: 'data:prune', args: 0 },
} satisfies ChannelMap<SyncApi, 'subscribeSyncLog'>;

/** Main pushes each new activity-log line on this channel. */
export const SYNC_LOG_APPEND_EVENT = 'sync-log:append';

export const syncBridgeOnly = {
  subscribeSyncLog: { invokes: [], events: [SYNC_LOG_APPEND_EVENT] },
} satisfies BridgeOnlyChannels<SyncApi, 'subscribeSyncLog'>;
