import type { BaselineSpec } from './baseline.js';
import type { ProviderName } from './branded.js';
import type { CostScopeConfig } from './cost-scope.js';
import type { DefaultsConfig, DimensionsConfig, FocusSyncConfig, GcpSyncConfig, OrgTreeConfig, SyncConfig } from './config.js';
import type { ViewsConfig } from './views.js';

/** Discriminator value in the bundle YAML so arbitrary YAML files are
 *  rejected with a clear message instead of a cryptic validation error. */
export const CONFIG_BUNDLE_KIND = 'costgoblin-config-bundle';

/** Bumped when the bundle layout changes incompatibly. Parsers refuse
 *  newer versions (ask the user to update the app) and migrate older
 *  ones when possible. */
export const CONFIG_BUNDLE_SCHEMA_VERSION = 1;

/** Well-known S3 key (relative to the bucket root) where a team's shared
 *  configuration bundle is published. Anyone with read access to the CUR
 *  bucket — i.e. anyone who can already see the billing data — can fetch
 *  it, so access control rides on the IAM permissions the user must have
 *  anyway. */
export const CONFIG_BEACON_KEY = 'costgoblin/org-config.yaml';

/** A provider as it appears inside a bundle: identical to
 *  `ProviderConfig` minus its credential field. Bundles structurally cannot
 *  carry an AWS profile name or a GCP key-file path — both are
 *  machine-specific and the receiver picks their own on import. Mirrors the
 *  `ProviderConfig` discriminated union: one arm per provider type. */
export interface SharedAwsProviderConfig {
  readonly name: ProviderName;
  readonly type: 'aws';
  readonly sync: SyncConfig;
}

export interface SharedGcpProviderConfig {
  readonly name: ProviderName;
  readonly type: 'gcp';
  readonly sync: GcpSyncConfig;
}

/** A `focus` provider has no credential to strip. What it does carry is the
 *  folder it reads, which names a place on the sender's computer: an import
 *  keeps the receiver's own folder for a provider of the same name
 *  (`bundleConfigWithProfile`). */
export interface SharedFocusProviderConfig {
  readonly name: ProviderName;
  readonly type: 'focus';
  readonly sync: FocusSyncConfig;
}

export type SharedProviderConfig = SharedAwsProviderConfig | SharedGcpProviderConfig | SharedFocusProviderConfig;

/** `CostGoblinConfig` with the machine-specific parts stripped. */
export interface SharedCostGoblinConfig {
  readonly providers: readonly SharedProviderConfig[];
  readonly defaults: DefaultsConfig;
}

export type BundleSectionId = 'config' | 'dimensions' | 'orgTree' | 'costScope' | 'views' | 'baselines';

/** The shareable configuration surface. `config` and `dimensions` are
 *  mandatory — a bundle without them couldn't bootstrap a working app.
 *  The rest are included only when present on the exporting machine.
 *  `baselines` carries only the user-authored specs (scope + basis + manual
 *  overrides) — never the volatile computed stats/history. */
export interface ConfigBundleSections {
  readonly config: SharedCostGoblinConfig;
  readonly dimensions: DimensionsConfig;
  readonly orgTree?: OrgTreeConfig | undefined;
  readonly costScope?: CostScopeConfig | undefined;
  readonly views?: ViewsConfig | undefined;
  readonly baselines?: readonly BaselineSpec[] | undefined;
}

export interface ConfigBundle {
  readonly schemaVersion: number;
  readonly appVersion: string;
  readonly exportedAt: string;
  /** SHA-256 (hex) over the canonical JSON form of `sections`. Lets two
   *  colleagues compare bundles out-of-band and flags files edited after
   *  export. A mismatch is surfaced as a warning, not a hard failure. */
  readonly fingerprint: string;
  readonly sections: ConfigBundleSections;
}

/** Human-readable digest of a parsed bundle, shown on the import preview
 *  so the user can see exactly what will be applied before confirming. */
export interface ConfigBundleSummary {
  readonly schemaVersion: number;
  readonly appVersion: string;
  readonly exportedAt: string;
  readonly fingerprint: string;
  /** False when the file content no longer matches its fingerprint
   *  (edited after export). */
  readonly fingerprintValid: boolean;
  readonly sections: readonly BundleSectionId[];
  readonly providers: readonly { readonly name: string; readonly dailyBucket: string }[];
  readonly builtInDimensionCount: number;
  readonly tagDimensionCount: number;
  readonly orgTreeNodeCount: number;
  readonly exclusionRuleCount: number;
  readonly viewCount: number;
  readonly baselineCount: number;
}

export type ExportConfigBundleResult =
  | { readonly status: 'saved'; readonly path: string }
  | { readonly status: 'canceled' }
  | { readonly status: 'error'; readonly message: string };

export type PreviewConfigBundleResult =
  | { readonly status: 'ok'; readonly content: string; readonly summary: ConfigBundleSummary }
  | { readonly status: 'canceled' }
  | { readonly status: 'error'; readonly message: string };

export interface ApplyConfigBundleParams {
  /** Raw bundle file content. Re-parsed and re-validated in the main
   *  process — the renderer is never trusted to have done so. */
  readonly content: string;
  /** AWS credentials profile to inject into every imported provider.
   *  Multi-provider bundles needing distinct credentials per provider can
   *  adjust afterwards in the app. */
  readonly credentialsProfile: string;
}

export type ApplyConfigBundleResult =
  | { readonly status: 'applied'; readonly sections: readonly BundleSectionId[]; readonly backupDir: string | null }
  | { readonly status: 'error'; readonly message: string };

export type PublishConfigBundleResult =
  | { readonly status: 'published'; readonly location: string }
  | { readonly status: 'error'; readonly message: string };

export interface CheckConfigBeaconParams {
  readonly profile: string;
  readonly bucket: string;
}

export type CheckConfigBeaconResult =
  | { readonly status: 'found'; readonly location: string; readonly content: string; readonly summary: ConfigBundleSummary }
  | { readonly status: 'none' }
  | { readonly status: 'error'; readonly message: string };

// ---------------------------------------------------------------------------
// Peer data sharing — LAN, TLS-PSK (see packages/core/src/peer/). Lets a
// teammate with zero AWS access pull a teammate's billing data + config from
// one pasted "sharing key", with no S3 and no server.
// ---------------------------------------------------------------------------

/** Publisher-side state. When `enabled`, `sharingKey` is the CGSHARE1 token a
 *  teammate pastes to connect — it packs the host(s), port, this machine's
 *  public key, and the access secret. */
export interface DataSharingStatus {
  readonly enabled: boolean;
  readonly sharingKey: string | null;
  readonly label: string;
  readonly port: number | null;
  readonly hosts: readonly string[];
  /** Short fingerprint of this machine's identity, for out-of-band comparison. */
  readonly fingerprint: string | null;
  /** When a peer last fetched anything this sharing session (ISO), or null. */
  readonly lastServedAt: string | null;
  /** Data files served to peers this sharing session. */
  readonly filesServed: number;
  /** Address of the most recent peer to connect, or null. */
  readonly lastPeer: string | null;
  /** Total bytes served to peers this sharing session. */
  readonly bytesServed: number;
  /** Peers currently connected (TLS-PSK handshake completed). */
  readonly connectedClients: number;
  /** Recent serving throughput in bytes/second (trailing window), 0 when idle. */
  readonly bytesPerSecond: number;
  /** When sharing stops on its own if no peer requests anything before then
   *  (ISO). Every served request pushes it back; null when not sharing. */
  readonly autoStopsAt: string | null;
}

export type SharedPullPhase = 'idle' | 'connecting' | 'downloading' | 'importing' | 'done' | 'error';

/** Live progress of a consumer pull, polled by the UI while it runs. */
export interface SharedPullProgress {
  readonly active: boolean;
  readonly phase: SharedPullPhase;
  readonly filesDone: number;
  readonly filesTotal: number;
  readonly currentPeriod: string | null;
  /** Bytes downloaded so far / total to download (filtered to the selection). */
  readonly bytesDone: number;
  readonly bytesTotal: number;
  /** Set when `phase === 'error'`; the failure message to surface. */
  readonly error: string | null;
}

/** The selectable parts of a shared snapshot. `config` gates the config
 *  bundle AND the enrichment (account/region names) — without it the
 *  consumer's own names are left untouched. The rest are data tiers, gated
 *  and period-filtered. */
export type SharedSourceTier = 'config' | 'daily' | 'hourly' | 'cost-optimization';

/** A data tier (no `config`). */
export type SharedDataTier = 'daily' | 'hourly' | 'cost-optimization';

/** What the consumer chooses to pull. Omitting it pulls everything (the
 *  default, preserving refresh-without-choosing behaviour). */
export interface SharedPullSelection {
  /** Tiers to pull. Includes 'config' to apply the config/enrichment bundle. */
  readonly sources: readonly SharedSourceTier[];
  /** Explicit YYYY-MM periods to include for the data tiers, mirroring the
   *  sync month picker. Omit (undefined) to pull every available period. */
  readonly periods?: readonly string[] | undefined;
}

/** Per-tier availability derived from a teammate's signed manifest, so the UI
 *  can offer a month picker before committing to a download. */
export interface SharedSourceTierAvailability {
  readonly tier: SharedDataTier;
  /** Distinct YYYY-MM periods available for this tier, sorted ascending. */
  readonly periods: readonly string[];
  readonly fileCount: number;
  readonly bytes: number;
}

/** How much account/region naming a snapshot would apply (the manifest's
 *  enrichment, counted after the same strict decode the pull applies). A part
 *  that fails to decode counts 0 — it would be rejected, not written. */
export interface SharedEnrichmentSummary {
  readonly accounts: number;
  readonly regions: number;
}

/** What a teammate is offering, fetched + verified without downloading data. */
export interface SharedSourcePreview {
  readonly label: string;
  readonly fingerprint: string;
  readonly hasConfig: boolean;
  /** Digest of the bundled config, when present, for the "what will I apply?" card. */
  readonly configSummary: ConfigBundleSummary | null;
  /** Account/region names the snapshot would replace — gated, like the config
   *  bundle, on the `config` tier. Null when neither part would be applied. */
  readonly enrichment: SharedEnrichmentSummary | null;
  readonly tiers: readonly SharedSourceTierAvailability[];
}

export type PreviewSharedSourceResult =
  | { readonly status: 'ok'; readonly preview: SharedSourcePreview }
  | { readonly status: 'error'; readonly message: string };

export type DataSharingResult =
  | { readonly status: 'ok'; readonly sharing: DataSharingStatus }
  | { readonly status: 'error'; readonly message: string };

/** Consumer-side: the single shared source this machine pulls from. */
export interface SharedSourceInfo {
  readonly label: string;
  readonly fingerprint: string;
  readonly host: string;
  readonly port: number;
  readonly lastPulledAt: string | null;
  readonly periods: readonly string[];
  /** The tiers/periods chosen on the last pull, for pre-seeding a reconnect. */
  readonly selection?: SharedPullSelection | undefined;
}

export type PullSharedSourceResult =
  | { readonly status: 'ok'; readonly source: SharedSourceInfo; readonly filesDownloaded: number }
  | { readonly status: 'error'; readonly message: string };
