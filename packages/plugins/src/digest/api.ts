// The Digest plugin's contract with the renderer. Pure data and types: the
// sandboxed preload bundles this file through `@costgoblin/core/api`.
import type { BridgeOnlyChannels, ChannelMap } from '@costgoblin/core/api';
import type { DigestEvent, DigestParams, DigestResult, DigestStatus } from '@costgoblin/core';

/** The digest plugin: unusual spend, and the notification after a sync. */
export interface DigestApi {
  /** One week's or month's digest: the days on which a dimension value cost
   *  far more or less than usual, and the values whose cost moved against
   *  the previous period, for every enabled dimension. Computed from the
   *  data as it is now, capped at the cost scope's freshness lag. */
  getDigest(params: DigestParams): Promise<DigestResult>;
  /** What the scan after the last syncs found that the user has not opened
   *  the page for yet, and whether such a scan shows a desktop notification. */
  getDigestStatus(): Promise<DigestStatus>;
  /** Turn the desktop notification after a sync on or off (per workspace). */
  setDigestNotifications(enabled: boolean): Promise<DigestStatus>;
  /** The user is looking at the digest: clear the unseen count. */
  markDigestSeen(): Promise<DigestStatus>;
  /** Status changes, and requests to show a period (the user clicked a
   *  notification). Returns an unsubscribe fn. Pushed via IPC. */
  subscribeDigest(listener: (event: DigestEvent) => void): () => void;
}

export const digestChannels = {
  getDigest: { channel: 'digest:get', args: 1 },
  getDigestStatus: { channel: 'digest:status', args: 0 },
  setDigestNotifications: { channel: 'digest:set-notifications', args: 1 },
  markDigestSeen: { channel: 'digest:mark-seen', args: 0 },
} satisfies ChannelMap<DigestApi, 'subscribeDigest'>;

/** Main pushes status changes and requests to show a period on this channel. */
export const DIGEST_EVENT = 'digest:event';

export const digestBridgeOnly = {
  subscribeDigest: { invokes: [], events: [DIGEST_EVENT] },
} satisfies BridgeOnlyChannels<DigestApi, 'subscribeDigest'>;
