/** Default built-in dimensions and the merge that reconciles a loaded
 *  dimensions.yaml against them. Kept in its own module (no electron imports)
 *  so the merge logic is unit-testable without booting the main process. */

import { asDimensionId, LEGACY_DIMENSION_ID_RENAMES } from '@costgoblin/core';
import type { BuiltInDimension, DimensionsConfig } from '@costgoblin/core';
import { PROVIDER_ABSENT_DIMENSIONS, type TemplateProviderType } from '../config-templates.js';

export const DEFAULT_BUILT_INS: readonly BuiltInDimension[] = [
  // Injected at read time by buildSource (constant column per provider
  // branch) — never stored in Parquet. With several same-type providers this
  // is the payer/billing-source axis.
  { name: asDimensionId('provider'), label: 'Provider', field: 'provider', description: 'Which configured billing source the cost came from. With multiple payer accounts, this is the payer axis.' },
  { name: asDimensionId('account'), label: 'Account', field: 'account_id', displayField: 'account_name', description: 'Cloud account the cost was charged to: the AWS account or GCP project. Main axis for org/team-level rollups.', useOrgAccounts: true },
  { name: asDimensionId('region'), label: 'Region', field: 'region', description: 'Cloud region where the resource ran (eu-west-1, us-central1). Useful for spotting unintended multi-region sprawl.', useRegionNames: true },
  { name: asDimensionId('service'), label: 'Service', field: 'service', description: 'Service the cost came from (FOCUS ServiceName, e.g. "Amazon Simple Storage Service", "BigQuery") — the broadest "what cost me this?" view.' },
  // Exact provider service code (x_ServiceCode, e.g. AmazonS3). Off by
  // default — the display-name Service dim covers browsing; this one exists
  // for exact-code filters and the built-in premium-support exclusion rule.
  // GCP fills it with an opaque service id, so a GCP-only workspace omits it
  // (PROVIDER_ABSENT_DIMENSIONS).
  { name: asDimensionId('service_code'), label: 'Service Code', field: 'service_code', description: 'Exact provider service code (AmazonEC2, AmazonS3 on AWS; an opaque service ID on GCP). Use for precise filters where display names are ambiguous.', enabled: false },
  { name: asDimensionId('service_category'), label: 'Service Category', field: 'service_category', description: 'Standardized FOCUS category (Compute, Storage, Databases — ~13 values, identical across cloud providers). Good for exec summaries.' },
  { name: asDimensionId('charge_category'), label: 'Charge Category', field: 'charge_category', description: 'Usage vs Purchase vs Tax vs Credit vs Adjustment. Filter this to isolate real usage from billing events.' },
  { name: asDimensionId('pricing_category'), label: 'Pricing Category', field: 'pricing_category', description: 'How the usage was priced: Standard (on-demand), Committed (covered by a Savings Plan, RI or CUD), Dynamic (spot). Commitment and spot coverage at a glance.', enabled: false },
  { name: asDimensionId('commitment_status'), label: 'Commitment Status', field: 'commitment_status', description: 'Used vs Unused commitment (RI/SP) cost. Filter to Unused to see commitment waste.', enabled: false },
  { name: asDimensionId('sku_meter'), label: 'SKU Meter', field: 'sku_meter', description: 'Fine-grained usage meter like EUC1-Requests-Tier2 (the CUR usage-type equivalent). Use for instance/storage-tier breakdowns.', enabled: false },
  // What a GCP service breaks down into, where SKU Meter only holds an id. Off
  // by default, so the rollup doesn't carry it; a chart that falls back to it
  // reads the raw Parquet, as SKU Meter does on AWS. An AWS-only workspace
  // leaves it out (PROVIDER_ABSENT_DIMENSIONS).
  { name: asDimensionId('description'), label: 'Description', field: 'description', description: 'What the charge is for, in the provider\'s words, such as "N2 Instance Core running". Breaks a service down into what it bills.', enabled: false },
  // The AWS description without its price, region and ids (see
  // short-description.ts in core): what an AWS service breaks down into, in
  // words where SKU Meter has codes. Off by default, as Description is. A GCP
  // row's short description is its description, so a GCP-only workspace
  // leaves it out (PROVIDER_ABSENT_DIMENSIONS).
  { name: asDimensionId('short_description'), label: 'Short Description', field: 'short_description', description: 'What the charge is for, without the price, region and ids AWS writes into the description, such as "GB Data Processed by NAT Gateways". Readable where SKU Meter is a code.', enabled: false },
  { name: asDimensionId('operation'), label: 'Operation', field: 'operation', description: 'API operation billed for (RunInstances, GetObject). Useful for API-level cost attribution.', enabled: false },
  // Very high cardinality. The Explorer references it directly, so
  // click-to-filter on a resource cell works whether or not this dim is
  // enabled.
  { name: asDimensionId('resource_id'), label: 'Resource', field: 'resource_id', description: 'Resource the cost came from: an AWS ARN or ID (arn:aws:rds:…, i-0abc…) or a GCP resource name (//compute.googleapis.com/…). High-cardinality — useful for drilling into specific resources.' },
];

/** Renames we want propagated to existing configs. Only overrides the stored
 *  label when it still matches the previous default — if the user had typed
 *  their own label we leave it alone. */
const LEGACY_LABEL_RENAMES: Record<string, { from: string; to: string }> = {
  service: { from: 'AWS Service', to: 'Service' },
};

/** Earlier default descriptions that named AWS alone, though GCP fills these
 *  dims too. The editor saves the whole config, so they sit in users'
 *  dimensions.yaml; one that still matches is replaced with the current
 *  default, while a description the user wrote is kept. A Map, not a record:
 *  dimension names come from shareable config, and `constructor` must not
 *  find a prototype member. */
const LEGACY_DEFAULT_DESCRIPTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['account', ['AWS account the cost was charged to. Main axis for org/team-level rollups.']],
  ['region', ['AWS region where the resource ran. Useful for spotting unintended multi-region sprawl.']],
  ['service', [
    'Service the cost came from (FOCUS ServiceName, e.g. "Amazon Simple Storage Service") — the broadest "what cost me this?" view.',
    'AWS service code (EC2, S3, RDS, etc.) — the broadest "what cost me this?" view.',
  ]],
  ['service_code', ['Exact AWS service code (AmazonEC2, AmazonS3). Use for precise filters where display names are ambiguous.']],
  ['resource_id', [
    'AWS resource ID or ARN (i-0abc…, arn:aws:rds:…). High-cardinality — useful for drilling into specific resources.',
    'AWS resource ID or ARN (i-0abc…, arn:aws:rds:…). High-cardinality — enable when investigating a specific resource.',
  ]],
  ['pricing_category', [
    'How the usage was priced: Standard (on-demand), Committed (RI/SP-covered), Dynamic (spot). Spot commitment coverage at a glance.',
    'How the usage was priced — Standard (on-demand), Committed (RI/SP-covered), Dynamic (spot).',
  ]],
]);

/** Built-in dims retired from every config, with what replaced them in the
 *  legacy rename map (see LEGACY_DIMENSION_ID_RENAMES): the CUR-era dims whose
 *  column the FOCUS 1.2 migration removed (#515), which would binder-error
 *  every query, and Country and Continent, which duplicated Region. They are
 *  dropped at merge time, and DEFAULT_BUILT_INS no longer lists them, so they
 *  never come back. Derived from the rename map so the two can't drift:
 *  persisted references to a dropped dim follow it to its successor. */
const RETIRED_BUILTIN_DIM_NAMES: ReadonlySet<string> = new Set(
  Object.keys(LEGACY_DIMENSION_ID_RENAMES),
);

/** True when a default dimension cannot be populated by ANY configured
 *  provider — every provider type in the workspace lists it absent. Those are
 *  the dims the wizard omits; the merge drops them from a loaded config and
 *  never re-adds them, or a GCP-only workspace gets a group-by that renders
 *  one blank (or opaque) value per row. With no providers configured (fresh
 *  install, or a costgoblin.yaml that doesn't load) nothing is dropped. A
 *  mixed workspace keeps the dim because at least one provider can fill it. */
export function isAbsentForAllProviders(name: string, providerTypes: readonly TemplateProviderType[]): boolean {
  return providerTypes.length > 0
    && providerTypes.every(t => PROVIDER_ABSENT_DIMENSIONS[t].has(name));
}

export function mergeDefaultBuiltIns(
  loaded: DimensionsConfig,
  providerTypes: readonly TemplateProviderType[],
): DimensionsConfig {
  const defaultsByName = new Map(DEFAULT_BUILT_INS.map(d => [d.name, d]));
  // Backfill description on existing entries for any default whose config
  // predates the description field, and replace one that is still an old
  // default (LEGACY_DEFAULT_DESCRIPTIONS). User-set fields (label, aliases,
  // a description they wrote) are kept.
  // Also backfill useRegionNames=true on the Region dim so pre-existing
  // configs don't regress from friendly names back to raw codes now that the
  // alias injection is gated on this flag.
  const surviving = loaded.builtIn.filter(d => !RETIRED_BUILTIN_DIM_NAMES.has(String(d.name))
    && !isAbsentForAllProviders(String(d.name), providerTypes));
  const backfilled = surviving.map(d => {
    let next = d;
    const rename = LEGACY_LABEL_RENAMES[d.name];
    if (rename?.from === next.label) {
      next = { ...next, label: rename.to };
    }
    const defaultDescription = defaultsByName.get(next.name)?.description;
    const staleDescription = next.description === undefined
      || LEGACY_DEFAULT_DESCRIPTIONS.get(String(next.name))?.includes(next.description) === true;
    if (staleDescription && defaultDescription !== undefined && next.description !== defaultDescription) {
      next = { ...next, description: defaultDescription };
    }
    // Only the plain Region dim gets the backfill: another built-in on the
    // region column is something the user defined, with its own setting.
    if (next.name === 'region' && next.useRegionNames === undefined) {
      next = { ...next, useRegionNames: true };
    }
    return next;
  });
  const have = new Set(backfilled.map(d => d.name));
  // Skip re-adding a default that no configured provider can populate — this
  // is what keeps the GCP wizard's omission of service_category/operation/
  // sku_meter (and the opaque service_code) from being undone on the next
  // load.
  const missing = DEFAULT_BUILT_INS.filter(
    d => !have.has(d.name) && !isAbsentForAllProviders(String(d.name), providerTypes),
  );
  const changed = surviving.length !== loaded.builtIn.length
    || backfilled.some((d, i) => d !== surviving[i]);
  if (missing.length === 0 && !changed) return loaded;
  return {
    builtIn: [...backfilled, ...missing],
    tags: loaded.tags,
    ...(loaded.order === undefined ? {} : { order: loaded.order }),
  };
}
