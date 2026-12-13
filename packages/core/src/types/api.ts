import type { BuiltInDimension, CostGoblinConfig, DimensionsConfig, NormalizationRule, OrgNode, TagDimension } from './config.js';
import type {
  BaselineCreateInput,
  BaselineDetail,
  BaselineDriftRow,
  BaselineRecomputeStatus,
  BaselineRecord,
  BaselineSnapshot,
  BaselinesConfigState,
  BaselinesDiscoveryConfig,
  BaselinesListParams,
  BaselinesListResult,
  BaselineUpdatePatch,
} from './baseline.js';
import type { DigestEvent, DigestParams, DigestResult, DigestStatus } from './digest.js';
import type { RollupGrainEstimate } from '../rollup/estimator.js';
import type { ForecastParams, ForecastResult } from '../forecast/compute-forecast.js';
import type { GcsFolderKind } from '../sync/gcs-export-layout.js';
import type { ExportsStackDefaults } from '../aws-setup/exports-stack.js';
import type { BackfillCaseResult, BackfillRequest } from '../aws-setup/backfill.js';
import type { AliasSuggestion } from '../normalize/similarity.js';
import type { ViewsConfig } from './views.js';
import type { GcpIdentityResult } from './gcp-identity.js';
import type { BudgetsConfig, BudgetStatusParams, BudgetStatusResult } from './budgets.js';
import type { CostScopeConfig, CostScopePreviewRange, CostScopePreviewResult } from './cost-scope.js';
import type { WorkspaceCurrency } from './currency.js';
import type { TelemetryPreferences, TelemetryStatus, TelemetryOutboxEntry } from '../telemetry/types.js';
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
} from './sharing.js';
import type {
  ExplorerFilterValue,
  ExplorerFilterValuesParams,
  ExplorerOverviewParams,
  ExplorerOverviewResult,
  ExplorerPreferences,
  ExplorerPreferencesUpdate,
  ExplorerRowsParams,
  ExplorerRowsResult,
  AggregatedGroupCountParams,
  AggregatedTableParams,
  AggregatedTableResult,
} from './explorer.js';
import type {
  CommitmentCoverageParams,
  CommitmentCoverageResult,
  CommitmentsParams,
  CommitmentsResult,
} from './commitments.js';
import type {
  CostQueryParams,
  CostResult,
  DailyCostsParams,
  DailyCostsResult,
  EntityDetailParams,
  EntityDetailResult,
  MissingTagsParams,
  MissingTagsResult,
  CommitmentPaymentOption,
  CommitmentTerm,
  SavingsResult,
  SyncStatus,
  SyncLogLine,
  SyncLogLevel,
  TrendQueryParams,
  TrendResult,
} from './query.js';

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

/** What "Split into one workspace per source" did: the provider that stayed
 *  in the workspace, and the workspace each other provider moved to. */
export interface WorkspaceSplitSummary {
  readonly kept: string;
  readonly created: readonly { readonly provider: string; readonly workspace: string }[];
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

export interface CostApi {
  queryCosts(params: CostQueryParams): Promise<CostResult>;
  queryDailyCosts(params: DailyCostsParams): Promise<DailyCostsResult>;
  /** Where the period will end, from its spend so far and the recent daily
   *  run rate; the actual total once the period is over. */
  queryForecast(params: ForecastParams): Promise<ForecastResult>;
  queryTrends(params: TrendQueryParams): Promise<TrendResult>;
  queryMissingTags(params: MissingTagsParams): Promise<MissingTagsResult>;
  querySavings(): Promise<SavingsResult>;
  /** What the reservations and savings plans did over the range: used and
   *  unused cost, the usage they covered, each commitment. */
  queryCommitments(params: CommitmentsParams): Promise<CommitmentsResult>;
  /** Commitment coverage of the usage, split by a dimension. */
  queryCommitmentCoverage(params: CommitmentCoverageParams): Promise<CommitmentCoverageResult>;
  queryEntityDetail(params: EntityDetailParams): Promise<EntityDetailResult>;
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
  getConfig(): Promise<CostGoblinConfig>;
  getDimensions(): Promise<Dimension[]>;
  getOrgTree(): Promise<OrgNode[]>;
  /** Inventory for one provider's tier. `providerName` defaults to the
   *  first configured provider. */
  getDataInventory(tier?: DataTier, providerName?: string): Promise<DataInventoryResult>;
  /** The same shape built from what is on disk alone: no remote listing and
   *  no credentials, so `periods` are the local ones and the remote totals
   *  are zero. */
  getLocalDataInventory(tier?: DataTier, providerName?: string): Promise<DataInventoryResult>;
  syncPeriods(files: readonly { key: string; contentHash: string; size: number }[], syncId?: string): Promise<{ filesDownloaded: number; rowsProcessed: number }>;
  cancelSync(syncId?: string): Promise<void>;
  getFilterValues(dimensionId: string, filters: Record<string, readonly string[]>, dateRange?: { start: string; end: string }, opts?: { bypassCostScope?: boolean }, origin?: string): Promise<{ value: string; label: string; count: number }[]>;
  deleteLocalPeriod(period: string, tier?: DataTier, providerName?: string): Promise<void>;
  openDataFolder(): Promise<void>;
  ssoLogin(profile: string): Promise<void>;
  /** Establish GCP Application Default Credentials by spawning
   *  `gcloud auth application-default login`. Takes no profile: ADC is a
   *  single machine-wide credential, which is why this is its own method
   *  rather than an argument on `ssoLogin`. Rejects with a message
   *  containing `GCLOUD_CLI_NOT_FOUND` when the CLI is not installed. */
  /** Runs a gcloud sign-in. `'adc'` establishes Application Default
   *  Credentials (the listing half); `'cli'` signs the gcloud CLI itself in
   *  (the `gcloud storage rsync` download half). They are NOT interchangeable
   *  — a GCP sync authenticates through both stores, and re-running ADC cannot
   *  refresh a stale CLI account. Defaults to `'adc'`.
   *
   *  ADC is always the user's own login: a provider's
   *  `impersonateServiceAccount` is applied per client on top of it, so no
   *  provider needs to be named here. */
  gcloudLogin(mode?: GcloudLoginMode): Promise<void>;
  getAccountMapping(): Promise<AccountMappingStatus>;
  /** `postSetup` is true only on the launch immediately following the setup
   *  wizard (carried across the wizard's relaunch), so the UI can land the user
   *  on the data-sync screen instead of an empty dashboard. */
  getSetupStatus(): Promise<{ configured: boolean; postSetup: boolean }>;
  testConnection(params: { profile: string; bucket: string }): Promise<{ ok: boolean; error?: string | undefined }>;
  listAwsProfiles(): Promise<string[]>;
  listS3Buckets(profile: string): Promise<{ buckets: { name: string; region: string }[]; error?: string | undefined }>;
  browseS3(params: { profile: string; bucket: string; prefix: string }): Promise<{ prefixes: string[]; isBillingExport: boolean; detectedType: 'daily' | 'hourly' | 'cost-optimization' | 'cur-legacy' | 'unknown'; missingColumns: string[]; fileVersioning: ExportFileVersioning; error?: string | undefined }>;
  /** Saves the billing-exports CloudFormation template, with the wizard's
   *  answers as its parameter defaults, where the user picks. */
  saveExportsTemplate(defaults: ExportsStackDefaults): Promise<ExportConfigBundleResult>;
  /** Files the support case asking AWS to backfill the exports, through the
   *  Support API. Needs a Business support plan or above. */
  fileBackfillCase(request: BackfillRequest): Promise<BackfillCaseResult>;
  /** The release's hosted copy of that template, for a prefilled quick-create
   *  link; null while no bucket hosts it (save and upload instead). */
  getHostedExportsTemplateUrl(): Promise<string | null>;
  /** Projects visible to the gcloud CLI's active account. Backed by
   *  `gcloud projects list`, not an SDK call: the CLI is already a hard
   *  requirement of the GCP download path, so this adds no dependency where
   *  the Resource Manager client would. */
  listGcpProjects(): Promise<{ projects: readonly GcpProject[]; error?: string | undefined }>;
  /** Who each GCP credential path runs as — read-only, no tokens. The
   *  listing identity is what the Cloud Storage SDK reads (the provider's
   *  `keyFile`, else Application Default Credentials) with the provider's
   *  `impersonateServiceAccount` minted on top of it; the download identity is
   *  what `gcloud storage rsync` (and `gcloud projects list`) runs as —
   *  gcloud's credential, after its `auth/*` overrides, impersonating the
   *  provider's reader or else gcloud's own setting. `warnings` names every
   *  disagreement between the two, `notes` what cannot be checked.
   *
   *  `providerName` selects whose `impersonateServiceAccount` / `keyFile` to
   *  apply; omitted (the wizard, before a provider exists) both are treated
   *  as unset. An unknown or non-GCP name is `unavailable`. */
  getGcpIdentities(providerName?: string): Promise<GcpIdentityResult>;
  /** Buckets in one project, read through Application Default Credentials —
   *  the same client `browseGcs` and the sync's listing half build — as the
   *  user's own login, or as `impersonateServiceAccount` when given, which is
   *  then exactly the identity the provider will sync as. */
  listGcsBuckets(projectId: string, impersonateServiceAccount?: string): Promise<{ buckets: readonly { name: string }[]; error?: string | undefined }>;
  browseGcs(params: { projectId: string; bucket: string; prefix: string; impersonateServiceAccount?: string | undefined }): Promise<GcsBrowseResult>;
  /** Runs `gcloud storage ls` on one export folder as the identity the
   *  provider's downloads will run as (see `GcsDownloadCheckParams`), so the
   *  wizard proves the saved config can actually download before saving it. */
  verifyGcsDownload(params: GcsDownloadCheckParams): Promise<GcsDownloadCheckResult>;
  /** Write starter `costgoblin.yaml` / `dimensions.yaml` (only where absent)
   *  and reveal the config folder. `providerType` selects which arm is active
   *  in the template and which the other is commented out beside — a GCP user
   *  handed the AWS template has to delete a block before the app will start,
   *  which is exactly the friction this exists to remove. Defaults to `aws`. */
  scaffoldConfig(providerType?: 'aws' | 'gcp'): Promise<void>;
  /** Opens the system's folder picker. Resolves to the chosen folder's
   *  absolute path, or null when the user cancels. */
  pickFocusFolder(): Promise<string | null>;
  /** Reads a folder as a `focus` provider would, without saving anything. */
  checkFocusFolder(folder: string): Promise<FocusFolderCheck>;
  getSavingsPreferences(): Promise<SavingsPreferences>;
  saveSavingsPreferences(prefs: SavingsPreferencesUpdate): Promise<void>;
  getUIPreferences(): Promise<UIPreferences>;
  saveUIPreferences(prefs: UIPreferencesUpdate): Promise<void>;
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
  /** User-defined dashboard views. Read-modify-write through `saveViewsConfig`.
   *  `resetViewsConfig` overwrites the file with the seed (Cost Overview) view.
   *  `getViewsConfig` writes the seed views only when views.yaml doesn't
   *  exist; one that fails to parse or validate is left as it is and the call
   *  rejects with why. */
  getViewsConfig(): Promise<ViewsConfig>;
  saveViewsConfig(config: ViewsConfig): Promise<void>;
  resetViewsConfig(): Promise<ViewsConfig>;
  /** Reveal `views.yaml` in the OS file manager (Finder / Explorer). */
  revealViewsFolder(): Promise<void>;
  /** The currency the workspace's amounts are in: the `BillingCurrency` of
   *  the synced daily files; when they hold more than one, US dollars where
   *  every other amount can be converted (`converted`), and `mixed` where
   *  not. The queries convert the same providers, so this is what every cost
   *  the app shows is in. */
  getWorkspaceCurrency(): Promise<WorkspaceCurrency>;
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
  /** Monthly budgets (budgets.yaml). A workspace without the file has none;
   *  `getBudgets` rejects when the file exists but doesn't load.
   *  `saveBudgets` replaces the whole list, and refuses to add a filter on a
   *  dimension the workspace doesn't have (one a stored budget already has,
   *  on a dimension removed since, is kept). `queryBudgetStatus` forecasts
   *  each budget's month and says where it stands. */
  getBudgets(): Promise<BudgetsConfig>;
  saveBudgets(config: BudgetsConfig): Promise<void>;
  queryBudgetStatus(params: BudgetStatusParams): Promise<BudgetStatusResult>;
  /** Daily histogram + aggregate totals for the Explorer. Independent of
   *  sort so the histogram doesn't re-fetch when the user reorders a
   *  column. */
  queryExplorerOverview(params: ExplorerOverviewParams): Promise<ExplorerOverviewResult>;
  /** Top-|cost| sample rows under the explorer's filters + sort. Only
   *  fires when sort / filters / range / scope changes — the overview
   *  query handles the histogram independently. */
  queryExplorerRows(params: ExplorerRowsParams): Promise<ExplorerRowsResult>;
  queryAggregatedTable(params: AggregatedTableParams): Promise<AggregatedTableResult>;
  /** How many groups an aggregated table has: the `totalRows` a
   *  `queryAggregatedTable` asked with `deferTotalRows` left out. */
  countAggregatedGroups(params: AggregatedGroupCountParams): Promise<number>;
  /** Facet values for a single dim under the explorer's other filters.
   *  Rolls the current dim out of the filter set so the dropdown shows
   *  every value remaining under the other filters. */
  getExplorerFilterValues(params: ExplorerFilterValuesParams): Promise<ExplorerFilterValue[]>;
  getExplorerPreferences(): Promise<ExplorerPreferences>;
  /** Persist a partial preferences update. Omitted fields are preserved on
   *  disk — send only the fields being changed. See
   *  `ExplorerPreferencesUpdate` for why that matters. */
  saveExplorerPreferences(prefs: ExplorerPreferencesUpdate): Promise<void>;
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

  /** Create or update the provider named `providerName` (UPSERT — other
   *  configured providers are preserved). */
  writeConfig(config: {
    providerName: string;
    /** Provider arm to write. Omitted means `'aws'`, so pre-#517 callers
     *  keep their behaviour. `profile` is read only by the aws arm and
     *  `keyFile` only by the gcp one; `costOptBucket` is ignored for gcp,
     *  which has no Cost Optimization Hub analogue. For `focus`, `dailyBucket`
     *  is the folder to read and only `retentionDays` applies beside it. */
    type?: 'aws' | 'gcp' | 'focus' | undefined;
    profile: string;
    keyFile?: string | undefined;
    /** GCP only: the service account to read the bucket as. Authoritative
     *  when present — '' clears an existing entry's reader. Omit it to keep
     *  the entry's value (or none, for a new provider). */
    impersonateServiceAccount?: string | undefined;
    dailyBucket: string;
    /** Per-tier retention, each from that tier's own picker on the Confirm
     *  step. Omitted keeps the replaced entry's value, else the core default. */
    retentionDays?: number | undefined;
    hourlyRetentionDays?: number | undefined;
    costOptRetentionDays?: number | undefined;
    hourlyBucket?: string | undefined;
    costOptBucket?: string | undefined;
    tags?: { tagName: string; label: string; concept?: string | undefined }[] | undefined;
  }): Promise<void>;
  /** Swap the AWS credentials profile of one provider (default: the first),
   *  leaving bucket paths and every other config field untouched. */
  updateAwsProfile(profile: string, providerName?: string): Promise<void>;
  /** Remove a provider from the config by exact name. Its on-disk data tree
   *  is left in place (never a data-loss operation); rejects removing the
   *  last remaining provider. */
  removeProvider(providerName: string): Promise<void>;
  getAliasSuggestions(tagName: string): Promise<AliasSuggestion[]>;
  dismissSuggestion(tagName: string, canonical: string, aliases: readonly string[]): Promise<void>;
  acceptSuggestion(tagName: string, canonical: string, aliases: readonly string[]): Promise<void>;
  /** Cancel all queued (not yet running) DuckDB queries. Call on view
   *  navigation so stale queries from the previous view don't hold pool
   *  connections and slow down the new view's queries. */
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
  // --- Peer data sharing (LAN, TLS-PSK) ---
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
  cancelPendingQueries(): Promise<void>;
  /** Wipe every backend cache (LRU result cache, column probe cache,
   *  in-flight de-dup map, materialized base table, plus the in-memory
   *  config/dimensions/views snapshots). The base table is re-warmed in
   *  the background. The renderer should follow up with its own view
   *  refresh so the user sees fresh data. */
  clearAllCaches(): Promise<void>;
  /** Machine-derived DuckDB tuning defaults + ranges + the user's current
   *  overrides, for the performance settings UI. */
  getPerformanceInfo(): Promise<PerformanceInfo>;
  /** Persist DuckDB tuning overrides (null = auto) and apply them live. */
  setPerformanceSettings(perf: PerformanceSettings): Promise<void>;
  /** Resolve once the in-memory cost_base materialized table is ready (`true`)
   *  or the wait times out / no base is being built (`false`). The renderer
   *  awaits this before the startup dimension prewarm so those probes — and the
   *  first dashboard queries that follow — hit the in-memory base instead of
   *  racing the materialize with concurrent full raw-parquet scans. */
  awaitMaterializedBase(timeoutMs: number): Promise<boolean>;
  // --- Cost Baselines ---
  /** List baselines with filter/sort/paging; returns items plus the summed
   *  potential/realized over the filtered discovered partition. */
  listBaselines(params: BaselinesListParams): Promise<BaselinesListResult>;
  /** Full detail (record + stored daily history + snapshots) for one baseline. */
  getBaseline(id: string): Promise<BaselineDetail | null>;
  /** Pin a baseline for a scope. Rejects a duplicate normalized scope+basis. */
  createBaseline(input: BaselineCreateInput): Promise<BaselineRecord>;
  /** Atomic update: band edit + status change + note, with auto-summary. */
  updateBaseline(id: string, patch: BaselineUpdatePatch): Promise<BaselineRecord | null>;
  deleteBaseline(id: string): Promise<void>;
  /** Re-discover + recompute all baselines. `startFresh` replaces every
   *  discovered baseline (incl. user-edited) with a fresh discovery; otherwise
   *  untouched orphans are pruned and edited ones preserved. A baseline is
   *  rewritten only from data the run read: one whose data can't be read is
   *  left as it was. When discovery can't run (no data in the lookback, no
   *  grain), a start-fresh run wipes nothing and fails, as does a run that
   *  could refresh nothing: the status channel says why. */
  recomputeBaselines(opts?: { readonly startFresh?: boolean }): Promise<void>;
  /** Point-in-time snapshot history for a baseline (for trend analysis). */
  getBaselineSnapshots(id: string): Promise<readonly BaselineSnapshot[]>;
  /** "What changed" breakdown: contribution by a child dimension, trailing vs
   *  band window. */
  getBaselineDrift(id: string, childDimension: string): Promise<readonly BaselineDriftRow[]>;
  getBaselinesConfig(): Promise<BaselinesConfigState>;
  setBaselinesConfig(config: BaselinesDiscoveryConfig): Promise<BaselinesConfigState>;
  resetBaselinesConfig(): Promise<BaselinesConfigState>;
  // --- What changed digest ---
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
  /** Whether the embedded MCP server is listening right now. */
  getMcpServerRunning(): Promise<boolean>;
  /** Enable or disable the embedded MCP server (opt-in, OFF by default). The
   *  choice is saved per workspace as `mcp.enabled` in ui-preferences.json and
   *  honoured at every launch. Enabling starts the server and saves ON only
   *  once it listens; a failed start saves OFF and rejects. Disabling saves OFF,
   *  then stops the server. */
  setMcpServerRunning(enabled: boolean): Promise<void>;
  /** The shared secret a client must send as an `Authorization: Bearer <token>`
   *  header to reach the MCP server. The server never reads it from the URL. */
  getMcpToken(): Promise<string>;
  /** Rotate the MCP token, restarting the server if running. Returns the new
   *  token. Existing clients must update their config to keep working. */
  regenerateMcpToken(): Promise<string>;
  /** Opt-in telemetry channel preferences (all default OFF). */
  getTelemetryPreferences(): Promise<TelemetryPreferences>;
  /** Persist telemetry channel preferences and apply them live — enabling a
   *  channel lazily initialises the Sentry SDK, disabling all of them flushes
   *  and shuts it down. */
  setTelemetryPreferences(prefs: TelemetryPreferences): Promise<void>;
  /** Whether a DSN is configured and whether the SDK is active this session,
   *  so the UI can explain why nothing is (or is) being sent. */
  getTelemetryStatus(): Promise<TelemetryStatus>;
  /** The local telemetry audit log — one entry per event handed to the
   *  transport — so the user can see exactly what left the machine. Most
   *  recent first. */
  getTelemetryOutbox(): Promise<readonly TelemetryOutboxEntry[]>;
  // --- Workspaces ---
  /** Enumerate workspaces and which one is active. */
  getWorkspaces(): Promise<WorkspacesInfo>;
  /** Create a workspace from the given source. `switchTo` relaunches into it
   *  on success (the promise then never settles meaningfully). */
  createWorkspace(name: string, source: CreateWorkspaceSource, switchTo: boolean): Promise<WorkspacesInfo>;
  /** Rename a workspace. Renaming the active one relaunches the app. */
  renameWorkspace(from: string, to: string): Promise<WorkspacesInfo>;
  /** Delete a workspace and ALL its synced data/config. Rejects the active
   *  workspace and the last remaining one. */
  deleteWorkspace(name: string): Promise<WorkspacesInfo>;
  /** Persist the workspace as last-used and relaunch into it. */
  switchWorkspace(name: string): Promise<void>;
  /** Split the active workspace, which reads several billing sources, into
   *  one workspace per source: the first source stays, each other one moves
   *  to a new workspace named after it (with its synced data, moved on the
   *  restart this triggers). Rejects a workspace with one source. */
  splitWorkspace(): Promise<WorkspaceSplitSummary>;
  /** Finish the setup wizard: optionally claim a name for the initial
   *  'default' workspace (renamed just before restart), then relaunch with
   *  the post-setup flag. Pass null to keep the current name. */
  completeSetup(workspaceName: string | null): Promise<void>;
}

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
