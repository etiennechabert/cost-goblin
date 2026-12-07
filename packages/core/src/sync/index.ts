export {
  type ManifestFileEntry,
  type SyncManifest,
  type SyncState,
  createEmptySyncState,
  diffManifests,
} from './manifest.js';

export {
  type S3SyncOptions,
  type S3EndpointOptions,
  type SyncProgress,
  type ProgressCallback,
  type S3Handle,
  type S3ClientBaseConfig,
  createS3Handle,
  credentialChainProfile,
  profileRegion,
  s3ClientConfig,
  parseS3Path,
  isCredentialError,
  isS3SyncDownloadFailure,
} from './s3-client.js';

export {
  type DownloadOptions,
  type ObjectStoreHandle,
  type ProviderAuth,
  createObjectStoreHandle,
  isProviderAuth,
  parseObjectPath,
  providerAuth,
} from './object-store.js';

export {
  createGcsHandle,
  isGcloudCliAccountError,
  isGcloudDownloadFailure,
  isGcpBucketListDeniedMessage,
  isGcpCredentialError,
  parseGcsPath,
} from './gcs-client.js';

export { describeGcpImpersonationFailure, isGcpImpersonationError, isGcpKeyFileError, isGcpNetworkError } from './gcp-credential-errors.js';

export {
  type GcsStorageOptions,
  GCS_READ_ONLY_SCOPE,
  createGcsStorage,
} from './gcs-storage.js';

export {
  type AccountLookupFn,
  type AuthorizedUserSecret,
  type ParsedAdc,
  activeGcloudConfigPath,
  activeGcloudConfiguration,
  adcCredentialsLocation,
  classifyAccountLookupError,
  displayablePath,
  emailFromIdToken,
  grantsEmailScope,
  isPathPlaceholder,
  parseAdcJson,
  parseGcloudAccount,
  resolveListingIdentity,
  splitAccounts,
} from './gcp-identity.js';

export {
  type GcpProviderCredentialOptions,
  type ImpersonatedAdc,
  type ImpersonatedAdcSource,
  type ServiceAccountKeyFile,
  adcLoginImpersonationToKeep,
  classifyImpersonatedAdc,
  classifyServiceAccountKeyFile,
  impersonationTargetFromUrl,
} from './gcp-adc-classify.js';

export {
  GCS_BUCKET_NAME_RULES,
  assertValidGcsBucketName,
  isValidGcsBucketName,
  splitGcsLocation,
} from './gcs-bucket-name.js';

export {
  type BillingPeriod,
  type DataInventory,
  getDataInventory,
  getLocalDataInventory,
} from './data-inventory.js';

export {
  readSyncTimestamps,
  readTierLastSync,
  writeTierLastSync,
} from './sync-timestamps.js';

export {
  type SelectiveSyncOptions,
  syncSelectedFiles,
} from './selective-sync.js';

export {
  type GcpSelectiveSyncOptions,
  parseGcloudCompletedBytes,
  syncGcpSelectedFiles,
} from './gcp-selective-sync.js';

// The generic resolver and the raw candidate lists stay module-private: the
// vetted per-CLI finders are the only public entry points, so no consumer can
// bypass the trusted lists with its own.
export {
  findAwsCli,
  findGcloudCli,
  findGhCli,
  findGitCli,
  gcloudChildPath,
  gcloudSpawnShape,
} from './trusted-binaries.js';

export {
  type CanonicalizeConnection,
  type CanonicalizeOptions,
  type CanonicalizeResult,
  GcpCanonicalizeError,
  canonicalizeGcpPeriod,
} from './gcp-canonicalize.js';

export {
  type CanonicalizeDialect,
  type FocusCanonicalizeOptions,
  type FocusCanonicalizeResult,
  type FocusFileFormat,
  FocusCanonicalizeError,
  GENERIC_FOCUS_DIALECT,
  canonicalizeFocusFiles,
} from './focus-canonicalize.js';

export {
  type FocusFolderFile,
  type FocusFolderListing,
  type FocusFolderPeriod,
  type FocusRowReader,
  FocusFolderError,
  createFocusFolderStore,
  focusFileFormat,
  focusIndexPath,
  listFocusFolder,
  scanFocusFolder,
} from './focus-folder.js';

export {
  type FocusFolderSyncOptions,
  syncFocusFolderPeriods,
} from './focus-folder-sync.js';
export { focusAccountNamesPath, mergeFocusAccountNames, readFocusAccountNames } from './focus-account-names.js';

export { REQUIRED_FOCUS_COLUMNS } from './focus-contract.js';

export {
  type GcsFolderKind,
  type GcsTier,
  classifyGcsFolder,
  gcsTiersOverlap,
  isBillingPeriodFolder,
  parseBillingPeriod,
} from './gcs-export-layout.js';

export {
  type TierRetention,
  DEFAULT_RETENTION_DAYS,
  retentionCutoffPeriod,
  periodsOutsideRetention,
  configuredTierRetentions,
} from './retention.js';

export {
  providerEtagPath,
  providerMetaDir,
  providerRawDir,
  providerRollupDir,
  providerRoot,
} from './provider-paths.js';

export { type ExpectedDataType, getRawDirPrefix } from './tiers.js';

export {
  extractDate,
  extractPeriod,
  extractPeriodPrefix,
  groupByPeriod,
  hasSyncedTier,
  ifExists,
  isCreateNewDeliveryKey,
  isPartitionFolderName,
  listLocalMonths,
  LocalSyncStateError,
  pruneEtagPeriod,
  readEtags,
  resolveBucketPath,
  saveEtags,
} from './sync-utils.js';
