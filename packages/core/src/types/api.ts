import type { QueryApi } from '../api/query.js';
import type { ForecastApi } from '@costgoblin/plugins/forecast/api';
import type { TrendsApi } from '@costgoblin/plugins/trends/api';
import type { TagsApi } from '@costgoblin/plugins/tags/api';
import type { FindingsApi } from '@costgoblin/plugins/findings/api';
import type { CommitmentsApi } from '@costgoblin/plugins/commitments/api';
import type { BudgetsApi } from '@costgoblin/plugins/budgets/api';
import type { PluginsApi } from '../api/plugins.js';
import type { ExplorerApi } from '@costgoblin/plugins/explorer/api';
import type { DashboardsApi } from '@costgoblin/plugins/dashboards/api';
import type { BaselinesCostApi } from '@costgoblin/plugins/baselines/api';
import type { DigestApi } from '@costgoblin/plugins/digest/api';
import type { SharingApi } from '../api/sharing.js';
import type { AiAssistantApi } from '@costgoblin/plugins/ai-assistant/api';
import type { SyncApi } from '../api/sync.js';
import type { SetupApi } from '../api/setup.js';
import type { ConfigApi } from '../api/config.js';
import type { OrgApi } from '../api/org.js';
import type { DimensionsApi } from '../api/dimensions.js';
import type { CostScopeApi } from '../api/cost-scope.js';
import type { PreferencesApi } from '../api/preferences.js';
import type { TelemetryApi } from '../api/telemetry.js';
import type { WorkspacesApi } from '../api/workspaces.js';
import type { BuiltInDimension, TagDimension } from './config.js';
import type { BaselineRecomputeStatus } from './baseline.js';
import type { GcsFolderKind } from '../sync/gcs-export-layout.js';
import type { CommitmentPaymentOption, CommitmentTerm } from './query.js';

export interface SavingsPreferences {
  readonly hiddenActionTypes: readonly string[];
  readonly preferredCommitment: PreferredCommitment;
}

/** The commitment option the Savings totals count in each pool, like Cost
 *  Optimization Hub's "Commitment preferences". A null field means the option
 *  with the highest savings; a pool that has no option matching the preference
 *  falls back to its highest-savings option, as COH does. */
export interface PreferredCommitment {
  readonly term: CommitmentTerm | null;
  readonly paymentOption: CommitmentPaymentOption | null;
}

/** A save sends only the fields it changes; the rest of the file is kept. */
export type SavingsPreferencesUpdate = Partial<SavingsPreferences>;

/** The chart palettes a user can pick (ui-preferences.json `palette`). */
export type ChartPalette = 'standard' | 'vivid' | 'colorblind';

export function isChartPalette(value: unknown): value is ChartPalette {
  return value === 'standard' || value === 'vivid' || value === 'colorblind';
}

export interface UIPreferences {
  readonly theme: 'dark' | 'light';
  readonly palette: ChartPalette;
  readonly defaultViewId?: string | undefined;
  readonly performance?: PerformanceSettings | undefined;
  /** Whether the dashboards sidebar keeps its column beside the dashboard.
   *  Unpinned, it stays hidden until the pointer rests on the window's left
   *  edge. Unset reads as pinned. Machine-level, like theme and palette. */
  readonly dashboardsSidebarPinned?: boolean | undefined;
}

/** What a `saveUIPreferences` call sets: only the fields it carries are
 *  written, so a save never echoes the others back. Performance settings have
 *  their own save. */
export type UIPreferencesUpdate = Partial<Pick<UIPreferences, 'theme' | 'palette' | 'defaultViewId' | 'dashboardsSidebarPinned'>>;

/** User overrides for DuckDB resource tuning. `null` means "auto" — use the
 *  default (machine-derived for memory/threads; a fixed 2 for rollupConcurrency). */
export interface PerformanceSettings {
  readonly memoryLimitGB: number | null;
  readonly threads: number | null;
  /** Max monthly rollup partitions built in parallel. null = default (2). Kept
   *  low so a rebuild doesn't starve the cores that keep the UI responsive. */
  readonly rollupConcurrency: number | null;
}

/** Performance tuning context for the settings UI: the machine-derived defaults
 *  and valid ranges, plus the user's current overrides. */
export interface PerformanceInfo {
  readonly defaultMemoryGB: number;
  readonly defaultThreads: number;
  readonly defaultRollupConcurrency: number;
  readonly totalMemoryGB: number;
  readonly maxThreads: number;
  readonly maxRollupConcurrency: number;
  readonly minMemoryGB: number;
  readonly maxMemoryGB: number;
  readonly current: PerformanceSettings;
}

export interface WorkspaceSummary {
  readonly name: string;
  readonly active: boolean;
  /** Whether setup has completed (the workspace's costgoblin.yaml exists). */
  readonly configured: boolean;
  /** Recursive on-disk size; null when it couldn't be computed. */
  readonly sizeBytes: number | null;
  readonly lastUsedAt: string | null;
}

export interface WorkspacesInfo {
  /** 'pinned' when COSTGOBLIN_DATA_DIR/COSTGOBLIN_CONFIG_DIR pin the paths
   *  (dev/e2e) — workspace management is unavailable and the list is empty. */
  readonly mode: 'pinned' | 'workspace';
  readonly active: string | null;
  readonly workspaces: readonly WorkspaceSummary[];
}

export type CreateWorkspaceSource =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'copy-config' }
  | { readonly kind: 'bundle'; readonly content: string; readonly awsProfile: string };

export interface OrgAccount {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly status: string;
  readonly joinedTimestamp: string;
  readonly ouPath: string;
  readonly tags: Readonly<Record<string, string>>;
}

export interface OrgSyncResult {
  readonly accounts: readonly OrgAccount[];
  readonly orgId: string;
  readonly syncedAt: string;
}

export type AutoSyncStatus =
  | { readonly state: 'disabled' }
  | { readonly state: 'idle'; readonly lastRun: string | null; readonly nextRun: string | null; readonly providerErrors?: readonly ProviderSyncError[] | undefined }
  | { readonly state: 'checking'; readonly provider?: string | undefined }
  | { readonly state: 'syncing'; readonly tier: string; readonly filesDone: number; readonly filesTotal: number; readonly provider?: string | undefined }
  | { readonly state: 'error'; readonly message: string; readonly lastRun: string | null; readonly providerErrors?: readonly ProviderSyncError[] | undefined };

/** One provider's failure inside an auto-sync pass. Providers sync
 *  independently — one expired SSO session must not hide the others'
 *  results, so per-provider errors are collected instead of aborting. */
export interface ProviderSyncError {
  readonly provider: string;
  readonly message: string;
}

export interface OrgSyncProgress {
  readonly phase: 'accounts' | 'ous' | 'tags' | 'regions';
  readonly done: number;
  readonly total: number;
}

export type Dimension = BuiltInDimension | TagDimension;

export type DataTier = 'daily' | 'hourly' | 'cost-optimization';

/** Which gcloud credential store to sign in. A GCP sync authenticates through
 *  both: the listing SDK reads Application Default Credentials, while
 *  `gcloud storage rsync` runs as gcloud's own active account. */
export type GcloudLoginMode = 'adc' | 'cli';

/** A Google Cloud project the signed-in account can see. GCS has no analogue
 *  of S3's account-wide `ListBuckets` — `storage.getBuckets()` is scoped to a
 *  project — so the GCP browse flow needs this step where AWS does not. */
export interface GcpProject {
  readonly projectId: string;
  /** Human-readable project name; falls back to the id when unset. */
  readonly name: string;
}

/** An AWS Data Export's File versioning setting, as its S3 layout shows it.
 *  `overwrite` delivers into the partition folder itself; `create-new`
 *  (CREATE_NEW_REPORT) delivers each refresh into its own folder below it,
 *  where sync never reads. `unknown`: no partition yet, or it couldn't be listed. */
export type ExportFileVersioning = 'overwrite' | 'create-new' | 'unknown';

/** One folder level of a GCS bucket, as the setup wizard sees it. */
export interface GcsBrowseResult {
  /** Immediate child folder names, relative to the browsed prefix. */
  readonly prefixes: readonly string[];
  readonly folder: GcsFolderKind;
  /** Whether the browsed folder's first period partition actually holds
   *  `.parquet` shards. Only meaningful when `folder.kind === 'export'`; it
   *  stands in for the AWS side's manifest read, confirming there is data to
   *  sync rather than an empty partition the exporter created and never
   *  filled. */
  readonly hasParquet: boolean;
  /** True when the folder listing hit the handler's page cap and more children
   *  exist than were returned. Without this the UI presents a truncated
   *  listing as complete, so an export sitting past the cut looks absent. */
  readonly truncated: boolean;
  readonly error?: string | undefined;
}

/** What the setup wizard asks before saving a GCP provider: can the identity
 *  the provider's DOWNLOADS run as — gcloud's active account, impersonating
 *  `impersonateServiceAccount` when set — read this export folder? Listing
 *  runs through the Cloud Storage SDK and downloading through the gcloud CLI,
 *  so a folder the wizard could browse can still refuse the download. */
export interface GcsDownloadCheckParams {
  /** A `gs://bucket/prefix/` export folder, as the wizard collected it. */
  readonly bucketPath: string;
  /** The reader the provider will be saved with; omitted for none. */
  readonly impersonateServiceAccount?: string | undefined;
  /** The configured provider this run replaces, when it authenticates with a
   *  `keyFile` and no reader: the download runs with that key, so the check
   *  must too. Only ever names a provider — never a path. */
  readonly keyFileProvider?: string | undefined;
}

/** No secrets either way: `error` is gcloud's stderr or a remedy. */
/** What the setup wizard learns about a folder before saving it as a `focus`
 *  provider: the billing periods its FOCUS files hold, or why it can't be
 *  used. `issues` are sentences for the user (files left out and why). */
export type FocusFolderCheck =
  | {
      readonly ok: true;
      readonly fileCount: number;
      /** Newest first. */
      readonly periods: readonly { readonly period: string; readonly rows: number }[];
      /** Every `BillingCurrency` the files carry, sorted. */
      readonly currencies: readonly string[];
      readonly issues: readonly string[];
    }
  | { readonly ok: false; readonly error: string; readonly issues: readonly string[] };

export type GcsDownloadCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

export interface DataInventoryResult {
  /** Which configured provider this inventory describes. */
  readonly provider?: string | undefined;
  readonly periods: readonly {
    readonly period: string;
    readonly files: readonly { readonly key: string; readonly contentHash: string; readonly size: number }[];
    readonly totalSize: number;
    readonly localStatus: 'missing' | 'repartitioned' | 'stale';
  }[];
  readonly totalRemoteSize: number;
  readonly totalLocalPeriods: number;
  readonly totalRemotePeriods: number;
  /** ISO 8601 of the last successful sync for this tier, or null if never
   *  synced (imported-only or fresh). Durable across app restarts. */
  readonly lastSync: string | null;
  readonly local: {
    readonly periods: readonly string[];
    readonly diskBytes: number;
    readonly oldestPeriod: string | null;
    readonly newestPeriod: string | null;
  };
  /** Why the remote side is not in this inventory, when it holds the local
   *  periods alone and the user should be told: a `focus` provider whose
   *  folder could not be read. A sentence for the user. */
  readonly remoteError?: string | undefined;
}

export interface PruneResult {
  readonly deleted: readonly { readonly tier: DataTier; readonly period: string; readonly provider?: string | undefined }[];
}

/** Name strip patterns a preview could not apply, as 0-based indexes into the
 *  `nameStripPatterns` list it was given. Indexes only — never pattern text. */
export interface StripPatternIssues {
  /** Did not compile, or threw while running. */
  readonly invalid: readonly number[];
  /** Exceeded the per-pattern time budget. */
  readonly slow: readonly number[];
  /** Not evaluated: the preview's total time budget ran out first. */
  readonly skipped: readonly number[];
}

export interface ColumnValuesPreview {
  readonly values: { value: string; cost: number }[];
  readonly distinctCount: number;
  readonly period: string;
  /** Always present; all empty when there was nothing to strip. */
  readonly stripIssues: StripPatternIssues;
}

/** Everything the renderer asks the main process, as `window.costgoblin`:
 *  the union of each plugin's slice in `../api/`. A new method goes in its
 *  plugin's slice, with an entry in that slice's channel map. */
export interface CostApi extends
  QueryApi,
  ForecastApi,
  TrendsApi,
  TagsApi,
  FindingsApi,
  CommitmentsApi,
  BudgetsApi,
  ExplorerApi,
  DashboardsApi,
  BaselinesCostApi,
  DigestApi,
  SharingApi,
  AiAssistantApi,
  SyncApi,
  SetupApi,
  ConfigApi,
  OrgApi,
  DimensionsApi,
  CostScopeApi,
  PreferencesApi,
  TelemetryApi,
  WorkspacesApi,
  PluginsApi {}

export interface AccountMappingEntry {
  readonly accountId: string;
  readonly name: string;
  readonly orgPath: string;
  readonly email: string;
  readonly state: string;
}

export type AccountMappingStatus =
  | { readonly status: 'found'; readonly accounts: readonly AccountMappingEntry[]; readonly path: string }
  | { readonly status: 'missing' };

export interface UpdateInfo {
  readonly version: string;
  readonly releaseDate: string;
  readonly releaseNotes: string | null;
}

export type UpdateStage = 'check' | 'download' | 'install';

export interface UpdateLogEntry {
  readonly timestamp: number;
  readonly level: 'info' | 'warn' | 'error';
  readonly message: string;
}

export type UpdateStatus =
  | { readonly state: 'idle' }
  | { readonly state: 'checking' }
  | { readonly state: 'available'; readonly info: UpdateInfo }
  | { readonly state: 'downloading'; readonly percent: number; readonly info: UpdateInfo }
  | { readonly state: 'downloaded'; readonly info: UpdateInfo }
  | {
      readonly state: 'error';
      readonly error: string;
      readonly stage: UpdateStage;
      readonly logs: readonly UpdateLogEntry[];
    };

/**
 * The updater's state as pulled by the renderer on mount (`update:get-status`).
 * Status transitions are also pushed (`update:status-changed`), but a push made
 * before the renderer subscribed — e.g. the launch-time check finishing while
 * the window is still loading — is lost, so the renderer pulls this first.
 */
export interface UpdateSnapshot {
  readonly status: UpdateStatus;
  /** A check (startup or manual) has started since the app launched. Lets the
   *  settings row tell "up to date" (checked, nothing found) apart from "not
   *  checked yet" (e.g. the startup check is turned off) — both are `idle`. */
  readonly checkedThisSession: boolean;
}

export interface UpdateApi {
  checkForUpdates(): Promise<void>;
  downloadUpdate(): Promise<void>;
  quitAndInstall(): void;
  /** Relaunch the app (not an update) — used to apply a telemetry consent
   *  change, which can only take effect at startup. Pass `postSetup` when
   *  relaunching at the end of the setup wizard so the next launch can resume on
   *  the data-sync screen. */
  relaunch(postSetup?: boolean): void;
  onStatusChanged(callback: (status: UpdateStatus) => void): () => void;
  getAppVersion(): Promise<string>;
  /** Current updater state — pull on mount, then track `onStatusChanged`. */
  getStatus(): Promise<UpdateSnapshot>;
  /** Whether release builds check GitHub Releases at launch (the workspace's
   *  `updates.checkOnStartup`; missing or corrupt reads as true). */
  getCheckOnStartup(): Promise<boolean>;
  /** Save the startup-check preference. Takes effect at the next launch. */
  setCheckOnStartup(value: boolean): Promise<void>;
}

/** Live state of the on-disk daily rollup. Pushed to the renderer so the header
 *  can show whether dashboards are currently served from the pre-aggregated
 *  rollup (`ready`) or transiently from the slower raw path while a re-roll runs
 *  (`computing`) — e.g. after a dimensions save or a sync. `idle` = no rollup
 *  built yet (no local data); `failed` = the last build batch hit an error.
 *  `message` is the count summary ("N of M partitions failed"); `reason` is the
 *  underlying error (the DuckDB/IO message the build threw) so the user can tell
 *  *why* it failed without digging through logs. While `computing`, `periods`
 *  lists every month completed-first (the first `done` are built) and `active` is
 *  the subset whose build is in flight right now, so the popover can pulse those
 *  chips. */
export type RollupStatus =
  | { readonly state: 'idle' }
  | { readonly state: 'computing'; readonly done: number; readonly total: number; readonly periods: readonly string[]; readonly active: readonly string[] }
  | { readonly state: 'ready'; readonly periods: number }
  | { readonly state: 'failed'; readonly message: string; readonly reason: string; readonly periods: number };

/** Size KPIs for the built rollup vs the raw daily Parquet it's derived from.
 *  `rawBytes` is read from the local filesystem (no S3), so it's available even
 *  without AWS credentials. Null when no rollup is built. */
export interface RollupStats {
  readonly months: number;
  readonly rollupRows: number;
  readonly rollupBytes: number;
  readonly rawBytes: number;
}

export interface RollupApi {
  getStatus(): Promise<RollupStatus>;
  getStats(): Promise<RollupStats | null>;
  onStatusChanged(callback: (status: RollupStatus) => void): () => void;
}

/** The query engine: the DuckDB instance every dashboard and Explorer query
 *  runs on. It lives in a process of its own, which the main process starts
 *  again when it ends unexpectedly.
 *
 *  `running`: queries are served; `restartedAt` is when the engine last came
 *  back from an unexpected stop in this session (epoch ms), null if it never
 *  stopped. `restarting`: it stopped and its replacement is starting; queries
 *  wait for it. `stopped`: it stopped `deaths` times within `windowMinutes`,
 *  so it was not started again; every query fails until the user restarts
 *  it. */
export type QueryEngineState =
  | { readonly state: 'running'; readonly restartedAt: number | null }
  | { readonly state: 'restarting' }
  | { readonly state: 'stopped'; readonly deaths: number; readonly windowMinutes: number };

/** The engine's state, plus whether the app has stopped building the rollup
 *  on its own. That starts when the engine is `stopped` (the build is the
 *  heaviest work the app starts by itself) and lasts until the user asks for
 *  the rollup again, or the app is relaunched. */
export type QueryEngineStatus = QueryEngineState & { readonly rollupBuildsPaused: boolean };

/** Exposed as `window.costgoblinEngine`: pull the status on mount, then track
 *  `onStatusChanged`, like the rollup and update channels. */
export interface QueryEngineApi {
  getStatus(): Promise<QueryEngineStatus>;
  onStatusChanged(callback: (status: QueryEngineStatus) => void): () => void;
  /** Start a `stopped` engine again. The rollup build stays paused. */
  restart(): Promise<void>;
  /** Let the app build the rollup on its own again, and start now. */
  resumeRollupBuilds(): Promise<void>;
}

/** Push channel for live baseline recompute/discovery status — model of the
 *  rollup/update status channels. Exposed as `window.costgoblinBaselines`. */
export interface BaselinesApi {
  getStatus(): Promise<BaselineRecomputeStatus>;
  onStatusChanged(callback: (status: BaselineRecomputeStatus) => void): () => void;
}
