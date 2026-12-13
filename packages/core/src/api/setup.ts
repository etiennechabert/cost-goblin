import type { BackfillCaseResult, BackfillRequest } from '../aws-setup/backfill.js';
import type { ExportsStackDefaults } from '../aws-setup/exports-stack.js';
import type {
  ExportFileVersioning,
  FocusFolderCheck,
  GcloudLoginMode,
  GcpProject,
  GcsBrowseResult,
  GcsDownloadCheckParams,
  GcsDownloadCheckResult,
} from '../types/api.js';
import type { GcpIdentityResult } from '../types/gcp-identity.js';
import type { ExportConfigBundleResult } from '../types/sharing.js';
import type { ChannelMap } from './channel-map.js';

/** Setup: the wizard's sign-ins, its browsing of AWS, Google Cloud and FOCUS
 *  folders, and the starter files. */
export interface SetupApi {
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
}

export const setupChannels = {
  ssoLogin: { channel: 'data:sso-login', args: 1 },
  gcloudLogin: { channel: 'data:gcloud-login', args: 1 },
  getSetupStatus: { channel: 'setup:status', args: 0 },
  testConnection: { channel: 'setup:test-connection', args: 1 },
  listAwsProfiles: { channel: 'setup:list-profiles', args: 0 },
  listS3Buckets: { channel: 'setup:list-buckets', args: 1 },
  browseS3: { channel: 'setup:browse-s3', args: 1 },
  saveExportsTemplate: { channel: 'setup:save-exports-template', args: 1 },
  fileBackfillCase: { channel: 'setup:file-backfill-case', args: 1 },
  getHostedExportsTemplateUrl: { channel: 'setup:hosted-exports-template-url', args: 0 },
  listGcpProjects: { channel: 'setup:list-gcp-projects', args: 0 },
  getGcpIdentities: { channel: 'data:gcp-identities', args: 1 },
  listGcsBuckets: { channel: 'setup:list-gcs-buckets', args: 2 },
  browseGcs: { channel: 'setup:browse-gcs', args: 1 },
  verifyGcsDownload: { channel: 'setup:verify-gcs-download', args: 1 },
  scaffoldConfig: { channel: 'setup:scaffold-config', args: 1 },
  pickFocusFolder: { channel: 'setup:pick-focus-folder', args: 0 },
  checkFocusFolder: { channel: 'setup:check-focus-folder', args: 1 },
} satisfies ChannelMap<SetupApi>;
