import type { Capability, SourceDefinition } from '../definition.js';
import { specCasedPricingCategory } from '../projection-sql.js';
import { validateGcpProvider } from './config.js';

/** gcloud's config dir inside the sandbox, created empty before a launch. */
const GCLOUD_DIR = 'gcloud';

/** Names gcloud keeps credentials under in its config dir, besides the ADC
 *  and token files the pins point at. */
const GCLOUD_CREDENTIAL_STORES = new Set([
  'application_default_credentials.json',
  'access_token',
  'credentials.db',
  'access_tokens.db',
  'legacy_credentials',
]);

/** A GCS bucket fed by `scripts/gcp-focus-exporter` with Google's FOCUS 1.2
 *  BigQuery export, read with Application Default Credentials, a key file or
 *  an impersonated reader. */
export const gcpSource = {
  type: 'gcp',
  validate: validateGcpProvider,
  projection: {
    // 1: region falls back to x_Location; pricing_category takes FOCUS's
    // casing.
    revision: 1,
    // The GCP canonicalizer guarantees only the FOCUS contract columns:
    // x_Location reaches the files because it passes every export column
    // through, so an export without one has none.
    optionalColumns: ['x_Location'],
    // Google writes one rate per invoice month in `currency_conversion_rate`,
    // and bills with it.
    usdRateColumn: 'x_CurrencyConversionRate',
    // Google's description is the SKU's name, with nothing to remove.
    rewritesChargeDescription: false,
    columnExprs: prefix => ({
      // Google leaves RegionId empty on multi-region and global charges
      // (BigQuery's US multi-region, Vertex AI's global endpoint) and names
      // the location in x_Location: 'us', 'europe', 'global'. Marketplace
      // rows have neither and stay ''.
      region: `COALESCE(NULLIF(${prefix}RegionId, ''), ${prefix}x_Location, '')`,
      pricingCategory: specCasedPricingCategory(prefix),
    }),
  },
  // No ServiceCategory and no CommitmentDiscount* column (CUDs arrive through
  // x_Credits), so those would render one blank value for every row; the
  // canonicalizer NULL-fills x_Operation, and fills SkuMeter from SkuId and
  // x_ServiceCode from x_ServiceId, opaque ids that only restate SKU and
  // Service.
  absentDimensions: new Set(['service_category', 'service_code', 'commitment_status', 'operation', 'sku_meter']),
  // No commitment lines: Google reports committed use discounts as credits.
  // The validator rejects `sync.costOptimization`.
  capabilities: new Set<Capability>(),
  sandbox: {
    // GOOGLE_CLOUD_PROJECT, CLOUDSDK_CORE_ACCOUNT,
    // CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE, GCE_METADATA_HOST, …, plus the
    // Cloud Storage SDK's endpoint redirect.
    prefixes: ['GOOGLE_', 'GCLOUD_', 'CLOUDSDK_', 'GCE_METADATA_'],
    names: ['STORAGE_EMULATOR_HOST', 'METADATA_SERVER_DETECTION'],
    pins: path => ({
      // Where `gcloud auth application-default login` would write ADC for this
      // config dir — so the sandbox stays self-consistent — and never does.
      GOOGLE_APPLICATION_CREDENTIALS: path(GCLOUD_DIR, 'application_default_credentials.json'),
      METADATA_SERVER_DETECTION: 'none',
      CLOUDSDK_CONFIG: path(GCLOUD_DIR),
      CLOUDSDK_AUTH_ACCESS_TOKEN_FILE: path(GCLOUD_DIR, 'access_token'),
      // An installation-scope `auth/disable_credentials` would otherwise turn
      // the token-file failure into unauthenticated API calls.
      CLOUDSDK_AUTH_DISABLE_CREDENTIALS: 'false',
      CLOUDSDK_CORE_CHECK_GCE_METADATA: 'false',
      // Without it the User-Agent build probes the metadata server.
      CLOUDSDK_METRICS_ENVIRONMENT: 'costgoblin-e2e',
      CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK: 'true',
      // Installation-scope `disable_usage_reporting = False` (an opted-in
      // install) is outside CLOUDSDK_CONFIG's reach; without this every gcloud
      // the run spawns — the "Signed in as" panel reads `gcloud config list`
      // on each Data & Sync visit — reports usage to Google.
      CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: 'true',
    }),
    // gcloud expects its config dir to exist.
    dirs: [[GCLOUD_DIR]],
    // Where a sign-in completed during a run would land.
    holdsCredentials: ([top, ...rest]) => top === GCLOUD_DIR && rest.some(part => GCLOUD_CREDENTIAL_STORES.has(part)),
  },
  bundle: {
    // Both GCP credential fields, not just keyFile. Omitting
    // `impersonateServiceAccount` meant any write-back stripped it, after
    // which `gcloud storage rsync` ran as the signed-in user and 403'd on a
    // bucket granted only to the service account — the least-privilege path
    // the setup guide recommends. No keyFile means Application Default
    // Credentials: the key is left out rather than written as null.
    credentialYaml: p => ({
      ...(p.keyFile === undefined ? {} : { keyFile: p.keyFile }),
      ...(p.impersonateServiceAccount === undefined ? {} : { impersonateServiceAccount: p.impersonateServiceAccount }),
    }),
    toShared: p => ({ name: p.name, type: 'gcp', sync: p.sync }),
    // A bundle carries no credential, so a provider of the same name on disk
    // keeps its key file or reader: dropping them made the next sync run as
    // the signed-in user. A new one lands on plain ADC, the
    // zero-configuration path.
    fromShared: (p, { existing }) => {
      const prior = existing.find(e => e.type === 'gcp' && e.name === p.name);
      const local = prior?.type === 'gcp' ? prior : undefined;
      return {
        name: p.name,
        type: 'gcp',
        ...(local?.keyFile === undefined ? {} : { keyFile: local.keyFile }),
        ...(local?.impersonateServiceAccount === undefined ? {} : { impersonateServiceAccount: local.impersonateServiceAccount }),
        sync: p.sync,
      };
    },
  },
  // No fallback to the daily bucket for an hourly tier left out: it means
  // the exporter publishes no such grain, and syncing the daily rows into
  // `raw/hourly-*` would draw one flat 24-hour block per day, which looks like
  // a data bug rather than a missing configuration.
  tierBucket: (provider, tier) => {
    if (tier === 'cost-optimization') {
      throw new Error(`Provider "${provider.name}" is a GCP billing export, which has no Cost Optimization Hub analogue`);
    }
    if (tier === 'hourly') {
      const hourlyBucket = provider.sync.hourly?.bucket;
      if (hourlyBucket === undefined) {
        throw new Error(`Provider "${provider.name}" has no sync.hourly bucket — set TIERS=daily,hourly on the exporter and add sync.hourly to the provider`);
      }
      return hourlyBucket;
    }
    return provider.sync.daily.bucket;
  },
  // No keyFile means Application Default Credentials, optionally
  // impersonating the reader on top.
  auth: provider => ({
    kind: 'gcp',
    ...(provider.keyFile === undefined ? {} : { keyFile: provider.keyFile }),
    ...(provider.impersonateServiceAccount === undefined ? {} : { impersonateServiceAccount: provider.impersonateServiceAccount }),
  }),
  authKind: 'gcp',
} satisfies SourceDefinition<'gcp'>;
