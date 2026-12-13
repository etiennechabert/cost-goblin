import type { Capability, SourceDefinition } from '../definition.js';
import { validateAwsProvider } from './config.js';

/** Where the AWS pins point inside the sandbox: every one stays absent. */
const AWS_DIR = 'aws';

/** A payer account's FOCUS 1.2 Data Export in S3, read with an
 *  `~/.aws/config` profile. */
export const awsSource = {
  type: 'aws',
  validate: validateAwsProvider,
  projection: {
    revision: 0,
    optionalColumns: [],
    // AWS's export has no exchange rate: an AWS account billed in another
    // currency cannot be converted.
    usdRateColumn: null,
    // AWS writes a sentence per price, region and reservation, which the
    // rewrite cuts down.
    rewritesChargeDescription: true,
    columnExprs: prefix => ({
      region: `COALESCE(${prefix}RegionId, '')`,
      pricingCategory: `COALESCE(${prefix}PricingCategory, '')`,
    }),
  },
  // AWS does fill ChargeDescription, but with one sentence per price, and SKU
  // Meter already breaks an AWS service down: Short Description, which every
  // provider fills, is what an AWS service breaks down into.
  absentDimensions: new Set(['description']),
  // Commitment lines (reservations and savings plans) and the Cost
  // Optimization Hub export.
  capabilities: new Set<Capability>(['commitmentLines', 'recommendationsExport']),
  sandbox: {
    // AWS_PROFILE, AWS_ACCESS_KEY_ID, AWS_WEB_IDENTITY_TOKEN_FILE,
    // AWS_CONTAINER_*, AWS_ENDPOINT_URL*, AWS_REGION, …
    prefixes: ['AWS_'],
    names: [],
    pins: path => ({
      AWS_CONFIG_FILE: path(AWS_DIR, 'config'),
      AWS_SHARED_CREDENTIALS_FILE: path(AWS_DIR, 'credentials'),
      AWS_LOGIN_CACHE_DIRECTORY: path(AWS_DIR, 'login', 'cache'),
      AWS_EC2_METADATA_DISABLED: 'true',
    }),
    dirs: [],
    // Every AWS pin lives under `aws/` and must stay absent.
    holdsCredentials: segments => segments[0] === AWS_DIR,
  },
  bundle: {
    credentialYaml: p => ({ credentialsProfile: p.credentialsProfile }),
    toShared: p => ({ name: p.name, type: 'aws', sync: p.sync }),
    // The same profile, picked on import, goes to every AWS provider: a
    // bundle carries none.
    fromShared: (p, { credentialsProfile }) => ({ name: p.name, type: 'aws', credentialsProfile, sync: p.sync }),
  },
  tierBucket: (provider, tier) => {
    if (tier === 'hourly') {
      return provider.sync.hourly?.bucket ?? provider.sync.daily.bucket;
    }
    if (tier === 'cost-optimization') {
      const costOptBucket = provider.sync.costOptimization?.bucket;
      if (costOptBucket === undefined) throw new Error('Cost optimization not configured');
      return costOptBucket;
    }
    return provider.sync.daily.bucket;
  },
  auth: provider => ({ kind: 'aws-profile', profile: provider.credentialsProfile }),
  authKind: 'aws-profile',
} satisfies SourceDefinition<'aws'>;
