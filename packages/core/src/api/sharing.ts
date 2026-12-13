import type {
  ApplyConfigBundleParams,
  ApplyConfigBundleResult,
  CheckConfigBeaconParams,
  CheckConfigBeaconResult,
  DataSharingResult,
  DataSharingStatus,
  ExportConfigBundleResult,
  PreviewConfigBundleResult,
  PreviewSharedSourceResult,
  PublishConfigBundleResult,
  PullSharedSourceResult,
  SharedPullProgress,
  SharedPullSelection,
  SharedSourceInfo,
} from '../types/sharing.js';
import type { ChannelMap } from './channel-map.js';

/** The sharing plugin: config bundles, and peer data sharing on the local
 *  network (TLS-PSK). */
export interface SharingApi {
  /** Export the org-shared config (providers minus credentials, dimensions,
   *  org tree, cost scope, views) as a single bundle file via a save
   *  dialog. */
  exportConfigBundle(): Promise<ExportConfigBundleResult>;
  /** Open-dialog + parse + validate a bundle file. Returns the raw content
   *  alongside the summary — the renderer hands the content back to
   *  `applyConfigBundle`, which re-validates in the main process. */
  previewConfigBundleFile(): Promise<PreviewConfigBundleResult>;
  /** Fetch + parse + validate a bundle from an explicit S3 location (the
   *  import dialog's "fetch from S3" source). Unlike `checkConfigBeacon`,
   *  failures are reported, never swallowed. */
  fetchConfigBundleFromS3(params: { profile: string; location: string }): Promise<PreviewConfigBundleResult>;
  /** Validate and write a bundle to the config directory. Existing config
   *  files are copied to a timestamped backup folder first. The chosen AWS
   *  profile is injected into every imported provider. */
  applyConfigBundle(params: ApplyConfigBundleParams): Promise<ApplyConfigBundleResult>;
  /** Publish the current config as a bundle to S3. Defaults to the
   *  well-known beacon key (`costgoblin/org-config.yaml`) at the root of
   *  the daily billing-export bucket, where teammates' setup wizards discover it;
   *  `location` overrides the destination (custom keys publish fine but
   *  are not auto-discovered). `profile` overrides the AWS profile for
   *  just this action (publishing needs s3:PutObject, which day-to-day
   *  read-only profiles often lack); defaults to the configured sync
   *  profile. */
  publishConfigBundle(params?: { location?: string | undefined; profile?: string | undefined }): Promise<PublishConfigBundleResult>;
  /** Probe a bucket for a published team configuration. Used by the setup
   *  wizard right after bucket selection. */
  checkConfigBeacon(params: CheckConfigBeaconParams): Promise<CheckConfigBeaconResult>;
  /** Publisher: current sharing state, including the sharing key while on. */
  getDataSharingStatus(): Promise<DataSharingStatus>;
  /** Publisher: start sharing this machine's data on the local network. */
  enableDataSharing(): Promise<DataSharingResult>;
  /** Publisher: stop sharing. */
  disableDataSharing(): Promise<DataSharingResult>;
  /** Publisher: rotate the access secret (revokes outstanding keys) and
   *  return a fresh sharing key. */
  rotateDataSharingKey(): Promise<DataSharingResult>;
  /** Consumer: fetch + verify a teammate's manifest WITHOUT downloading data,
   *  so the UI can show which tiers/months are on offer before committing. */
  previewSharedSource(key: string): Promise<PreviewSharedSourceResult>;
  /** Consumer: same preview, but for the already-saved source (the key stays
   *  in the main process — used by the "reconnect" affordance). */
  previewStoredSource(): Promise<PreviewSharedSourceResult>;
  /** Consumer: connect with a pasted sharing key, pull the snapshot over the
   *  encrypted channel, verify it, and import data + config locally. `selection`
   *  limits which tiers/periods are pulled; omit to pull everything. */
  addSharedSource(key: string, selection?: SharedPullSelection): Promise<PullSharedSourceResult>;
  /** Consumer: the configured shared source, or null if none. */
  getSharedSource(): Promise<SharedSourceInfo | null>;
  /** Consumer: live progress of an in-flight pull (polled by the UI). */
  getSharedPullProgress(): Promise<SharedPullProgress>;
  /** Consumer: re-pull from the configured source. `selection` overrides the
   *  stored choice; omit to reuse what was last pulled. */
  refreshSharedSource(selection?: SharedPullSelection): Promise<PullSharedSourceResult>;
  /** Consumer: forget the configured source (local data is left in place). */
  removeSharedSource(): Promise<void>;
}

export const sharingChannels = {
  exportConfigBundle: { channel: 'sharing:export-bundle', args: 0 },
  previewConfigBundleFile: { channel: 'sharing:preview-bundle-file', args: 0 },
  fetchConfigBundleFromS3: { channel: 'sharing:fetch-bundle-from-s3', args: 1 },
  applyConfigBundle: { channel: 'sharing:apply-bundle', args: 1 },
  publishConfigBundle: { channel: 'sharing:publish-bundle', args: 1 },
  checkConfigBeacon: { channel: 'sharing:check-beacon', args: 1 },
  getDataSharingStatus: { channel: 'data-sharing:status', args: 0 },
  enableDataSharing: { channel: 'data-sharing:enable', args: 0 },
  disableDataSharing: { channel: 'data-sharing:disable', args: 0 },
  rotateDataSharingKey: { channel: 'data-sharing:rotate', args: 0 },
  previewSharedSource: { channel: 'data-sharing:preview-source', args: 1 },
  previewStoredSource: { channel: 'data-sharing:preview-stored-source', args: 0 },
  addSharedSource: { channel: 'data-sharing:add-source', args: 2 },
  getSharedSource: { channel: 'data-sharing:get-source', args: 0 },
  getSharedPullProgress: { channel: 'data-sharing:pull-progress', args: 0 },
  refreshSharedSource: { channel: 'data-sharing:refresh-source', args: 1 },
  removeSharedSource: { channel: 'data-sharing:remove-source', args: 0 },
} satisfies ChannelMap<SharingApi>;
