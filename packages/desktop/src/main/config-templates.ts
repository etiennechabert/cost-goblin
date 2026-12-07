/**
 * Starter `costgoblin.yaml` / `dimensions.yaml` for a workspace with no config
 * yet — written by the `setup:scaffold-config` handler and by the setup
 * wizard's GCP step.
 *
 * Pure string building, kept out of the handler so the generated YAML can be
 * round-tripped through the real validators in a test. A template that fails to
 * parse strands the user on an app that will not start, with no clue which line
 * is wrong.
 */

import type { ProviderType } from '@costgoblin/core';

/** The provider types a starter config can be scaffolded for. A `focus`
 *  provider has none: the wizard writes its entry once a folder is picked. */
export type TemplateProviderType = 'aws' | 'gcp';

/** Built-in dimensions a provider's FOCUS export cannot meaningfully populate.
 *  GCP's export has no ServiceCategory and no CommitmentDiscount* column (CUDs
 *  arrive through x_Credits), so those render one blank value for every row;
 *  the canonicalizer NULL-fills x_Operation, and fills SkuMeter from SkuId and
 *  x_ServiceCode from x_ServiceId, opaque ids that only restate SKU and
 *  Service. AWS does fill ChargeDescription, but with one sentence per price,
 *  and SKU Meter already breaks an AWS service down, so Description stays out
 *  of an AWS-only workspace: Short Description, which every provider fills,
 *  is what an AWS service breaks down into. A generic FOCUS source can come
 *  from any vendor, so only the two AWS columns the rewrite has no source for
 *  are absent: it fills x_ServiceCode with the service name and leaves
 *  x_Operation NULL unless the files carry one. Shared by the setup writer (which omits them for
 *  that provider type) and the default-dimension merge (which drops them from,
 *  and never re-adds them to, a workspace whose every provider is one that
 *  cannot fill them). */
export const PROVIDER_ABSENT_DIMENSIONS: Record<ProviderType, ReadonlySet<string>> = {
  aws: new Set(['description']),
  gcp: new Set(['service_category', 'service_code', 'commitment_status', 'operation', 'sku_meter']),
  focus: new Set(['service_code', 'operation']),
};

const AWS_PROVIDER = `  - name: aws-main
    type: aws
    credentialsProfile: default  # <- your AWS CLI profile name
    sync:
      daily:
        bucket: s3://your-bucket/path/to/focus-export/  # <- path containing data/ and metadata/
        retentionDays: 365
      intervalMinutes: 60
`;

const GCP_PROVIDER = `  - name: gcp-main
    type: gcp
    # Bucket the exporter writes to: its BUCKET + PREFIX + the tier folder.
    # Credentials come from Application Default Credentials
    # (gcloud auth application-default login). Add impersonateServiceAccount
    # to read as a read-only service account instead — per provider, on top
    # of that same login (you need roles/iam.serviceAccountTokenCreator on it).
    # impersonateServiceAccount: costgoblin-reader@your-project.iam.gserviceaccount.com
    sync:
      daily:
        bucket: gs://your-bucket/focus/daily/
        retentionDays: 365
      # Only if the exporter runs with TIERS=daily,hourly.
      # hourly:
      #   bucket: gs://your-bucket/focus/hourly/
      #   retentionDays: 14
      intervalMinutes: 60
`;

/** Turn a provider block into the commented alternative shown beside the
 *  active one, so adding the second provider is uncommenting rather than
 *  looking up the shape.
 *
 *  The comment marker goes BEFORE the existing indentation, never in place of
 *  it. Trimming first (`# ${line.trimStart()}`) flattens every level to the
 *  same column, so a user who follows the instruction and strips the markers
 *  gets `- name:` and `type:` as siblings — invalid YAML, and an app that will
 *  not start until they work out the indentation themselves.
 *
 *  Blank lines stay blank: a `#` on its own is just trailing whitespace. */
function commented(block: string): string {
  return block
    .split('\n')
    .map(line => (line.trim() === '' ? '' : `# ${line}`))
    .join('\n');
}

export function buildConfigTemplate(providerType: TemplateProviderType): string {
  const forGcp = providerType === 'gcp';
  const active = forGcp ? GCP_PROVIDER : AWS_PROVIDER;
  // The prose sits at column 0 like the commented block below it, so removing
  // every `# ` in the selection leaves valid YAML and nothing half-indented.
  const alternative = forGcp
    ? `# An AWS provider looks like this — uncomment the block below to add one
# alongside the GCP provider above. It reads a FOCUS 1.2 Data Export from S3.
${commented(AWS_PROVIDER)}`
    : `# A GCP provider looks like this — uncomment the block below to add one
# alongside the AWS provider above. It reads the bucket filled by
# scripts/gcp-focus-exporter. There is no costOptimization tier: GCP has no
# analogue.
${commented(GCP_PROVIDER)}`;

  return `# CostGoblin configuration
# See https://github.com/etiennechabert/cost-goblin for documentation

providers:
${active}
${alternative}
defaults:
  periodDays: 30
  costMetric: effective
  # How many trailing days to treat as still settling. GCP's export refreshes
  # several times a day, so it needs less of a margin than AWS.
  lagDays: ${forGcp ? '1' : '2'}
`;
}

export function buildDimensionsTemplate(providerType: TemplateProviderType): string {
  // GCP's FOCUS export has no ServiceCategory column, so that dimension would
  // render a single blank value for every row. SubAccountId is the GCP
  // project, which is what "Account" means on that provider.
  const builtIn = providerType === 'gcp'
    ? `builtIn:
  - name: account
    label: Project
    field: account_id
    displayField: account_name
  - name: region
    label: Region
    field: region
  - name: service
    label: Service
    field: service
`
    : `builtIn:
  - name: account
    label: Account
    field: account_id
    displayField: account_name
  - name: region
    label: Region
    field: region
  - name: service
    label: Service
    field: service
  - name: service_category
    label: Service Category
    field: service_category
`;

  return `# Dimension configuration
# Built-in dimensions are always available. Add tag dimensions to map your
# resource tags (the FOCUS Tags map).

${builtIn}
# Map your resource tags below.
# tagName: the tag key exactly as it appears in the FOCUS Tags map
# concept: owner | product | environment (enables special UI features)
tags: []
  # Example:
  # - tagName: team
  #   label: Team
  #   concept: owner
  # - tagName: app
  #   label: Application
  #   concept: product
  # - tagName: env
  #   label: Environment
  #   concept: environment
`;
}
