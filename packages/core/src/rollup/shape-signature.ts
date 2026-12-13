import type { BuiltInDimension, DimensionsConfig, ProviderType, TagDimension } from '../types/config.js';
import type { CostMetric, ExclusionCondition, ExclusionRule, MarketplaceAttributionConfig } from '../types/cost-scope.js';
import { isDraftCondition } from '../types/cost-scope.js';
import { tagDimColumn, tagSqlColumn } from '../types/branded.js';
import { normalizeTagValue, resolveAlias } from '../normalize/normalize.js';
import { SOURCE_PROJECTION_REVISION } from '../query/provider-projection.js';
import { DEFAULT_SHORT_DESCRIPTION_LENGTH, SHORT_DESCRIPTION_COLUMN, shortDescriptionLength } from '../config/short-description-length.js';
import { canonicalJson, sha256Hex } from './digest.js';

/** Bump to invalidate every persisted rollup partition (e.g. when the stored
 *  partition schema or build semantics change in a backwards-incompatible way).
 *  A change to how one provider type's columns are read bumps that type's
 *  `projection.revision` (`sources/<type>/index.ts`, read here through
 *  SOURCE_PROJECTION_REVISION) instead, so other providers' rollups stay.
 *  v2: FOCUS 1.2 migration (#515) — canonical columns and cost metrics changed,
 *  so every CUR-era partition is invalid.
 *  v3: tag columns are stored under `tagSqlColumn` instead of the `tag_<key>`
 *  dimension id, which DuckDB could not tell apart from a case variant.
 *  v4: `usage_date` is the UTC day of ChargePeriodStart. Earlier builds took
 *  the machine's local day of AWS's tz-aware timestamps, and a partition
 *  dropped the rows that day put in another month.
 *  v5: a partition holds every row of its billing period's files. Earlier
 *  builds kept the rows dated in the period's own month only, and the others
 *  (see query/period-days.ts) were in no partition at all. */
export const ROLLUP_SCHEMA_VERSION = 5;

function isEnabled(d: { readonly enabled?: boolean | undefined }): boolean {
  return d.enabled !== false;
}

/** Resolve a rule-condition value through the dim's normalize + alias, mirroring
 *  builder.ts `normalizeRuleValue`. Exclusion rows are dropped at BUILD time, so
 *  an alias edit that changes which rows a rule matches IS a shape change — the
 *  one carve-out to "aliases are query-time and free". */
function resolveRuleValue(value: string, dim: BuiltInDimension | TagDimension | undefined): string {
  if (dim === undefined) return value;
  return resolveAlias(normalizeTagValue(value, dim.normalize), dim.aliases);
}

function findDim(dimensionId: string, dims: DimensionsConfig): BuiltInDimension | TagDimension | undefined {
  const builtIn = dims.builtIn.find(d => d.name === dimensionId);
  if (builtIn !== undefined) return builtIn;
  return dims.tags.find(t => tagDimColumn(t) === dimensionId);
}

/** True when a partition build applies none of the rule, mirroring builder.ts
 *  `buildRuleMatchExpr`: a condition with something to match (values, or
 *  matchMissing) names a dimension the config doesn't have. Such a rule stores
 *  the same bytes as no rule. Builds before that change dropped just the
 *  condition, so leaving the rule out of the digest re-rolls their partitions;
 *  the dimension coming back puts it in again. */
function matchesNothingAtBuild(rule: ExclusionRule, dims: DimensionsConfig): boolean {
  return rule.conditions.some(c =>
    !isDraftCondition(c) && findDim(c.dimensionId, dims) === undefined);
}

/** A condition's missing-value treatment, where it decides the stored bytes.
 *  Built-in columns are never NULL (buildSource coalesces them), so a condition
 *  on one without matchMissing builds what it always did and stays out of the
 *  digest. A tag column is NULL on untagged rows, which a rule on it used to
 *  drop as well (`NOT (NULL IN …)` is NULL); recording the flag on every tag
 *  condition re-rolls exactly the partitions built that way. */
function missingForSignature(c: ExclusionCondition, dims: DimensionsConfig): { matchMissing?: boolean } {
  const matchMissing = c.matchMissing === true;
  const dim = findDim(c.dimensionId, dims);
  const onTag = dim !== undefined && !('field' in dim);
  return onTag || matchMissing ? { matchMissing } : {};
}

/** True when a rule a partition build applies has a condition on a built-in
 *  dimension that reads `column`: the rows that build drops then depend on
 *  how the source writes the column, whether or not it is in the grain. */
function appliedRuleReads(column: string, rules: readonly ExclusionRule[], dims: DimensionsConfig): boolean {
  return rules.some(r => r.enabled && !matchesNothingAtBuild(r, dims) && r.conditions.some((c) => {
    if (isDraftCondition(c)) return false;
    const dim = findDim(c.dimensionId, dims);
    return dim !== undefined && 'field' in dim && dim.field === column;
  }));
}

export interface ShapeSignatureInput {
  /** Type of the provider whose rollup this is: it picks how that provider's
   *  raw columns are read into the stored ones (SOURCE_PROJECTION_REVISION). */
  readonly providerType: ProviderType;
  readonly dimensions: DimensionsConfig;
  readonly costMetric: CostMetric;
  /** All exclusion rules; only enabled ones contribute to the signature. */
  readonly rules: readonly ExclusionRule[];
  /** Marketplace re-attribution. Rewrites the `service` column (and `cost` on
   *  the list metric) at BUILD time, so it changes stored bytes and must feed
   *  the signature. Disabled/absent contributes nothing (matches pre-feature). */
  readonly marketplaceAttribution?: MarketplaceAttributionConfig | undefined;
  /** Digest of org-accounts.json content — see {@link computeOrgAccountsDigest}. */
  readonly orgAccountsDigest: string;
}

/** The set of enabled dimension columns that form the rollup grain, sorted.
 *  Built-in dims contribute their output column (`field`); tag dims their
 *  `tagSqlColumn`. This is what downstream routing compares a query's needed
 *  columns against. */
export function enabledGrainColumns(dims: DimensionsConfig): string[] {
  const cols = new Set<string>();
  for (const d of dims.builtIn) if (isEnabled(d)) cols.add(d.field);
  for (const t of dims.tags) if (isEnabled(t)) cols.add(tagSqlColumn(t));
  return [...cols].sort((a, b) => a.localeCompare(b));
}

/** Digest over every input that changes the BYTES stored in a rollup partition.
 *  Excludes query-time concerns (value aliases, normalize, lagDays, labels,
 *  order, defaultFilterValues, display-name resolution) so editing those never
 *  forces a re-roll. */
/** Canonical, order-independent shape of the marketplace config for the digest.
 *  Null when it contributes no rewrite (disabled or no usable rules) so toggling
 *  it off yields the same signature as a pre-feature build. */
function marketplaceForSignature(
  cfg: MarketplaceAttributionConfig | undefined,
): { service: string; operations: string[] }[] | null {
  if (!cfg?.enabled) return null;
  const rules = cfg.rules
    .filter(r => r.service.length > 0 && r.operations.length > 0)
    .map(r => ({ service: r.service, operations: [...r.operations].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => a.service.localeCompare(b.service));
  return rules.length === 0 ? null : rules;
}

export function computeShapeSignature(input: ShapeSignatureInput): string {
  const { dimensions, costMetric, rules, orgAccountsDigest } = input;

  const builtinDims = dimensions.builtIn
    .filter(isEnabled)
    // The injected `provider` dimension never enters the stored grain (see
    // rollupGrainColumns) — including it here would spuriously invalidate
    // every existing rollup the moment the dimension appears (#516 upgrade)
    // or is toggled, forcing a full re-roll that changes nothing.
    .filter(d => d.field !== 'provider')
    .map(d => ({ kind: 'builtin', name: d.name, field: d.field }))
    .sort((a, b) => a.name.localeCompare(b.name));
  // The cut is made where the source is read, so the length is in the stored
  // values, and in which rows an exclusion rule on the column drops at build
  // time. Only when the column is in the grain or such a rule reads it (the
  // dimension can be off then), and only a length other than the default, so
  // a dimension left as it came adds nothing.
  const cutLength = shortDescriptionLength(dimensions);
  const readsShortDescription = builtinDims.some(d => d.field === SHORT_DESCRIPTION_COLUMN)
    || appliedRuleReads(SHORT_DESCRIPTION_COLUMN, rules, dimensions);
  const shortDescriptionCut = readsShortDescription && cutLength !== DEFAULT_SHORT_DESCRIPTION_LENGTH
    ? cutLength
    : null;

  const tagDims = dimensions.tags
    .filter(isEnabled)
    .map(t => ({
      kind: 'tag',
      column: tagSqlColumn(t),
      tagName: t.tagName ?? null,
      accountTagFallback: t.accountTagFallback ?? null,
      missingValueTemplate: t.missingValueTemplate ?? null,
      pathSegment: t.pathSegment ?? null,
    }))
    .sort((a, b) => a.column.localeCompare(b.column));

  const exclusionRules = rules
    .filter(r => r.enabled && !matchesNothingAtBuild(r, dimensions))
    .map(r => ({
      conditions: r.conditions.map(c => ({
        dimensionId: c.dimensionId,
        values: [...c.values].map(v => resolveRuleValue(v, findDim(c.dimensionId, dimensions))).sort((a, b) => a.localeCompare(b)),
        ...missingForSignature(c, dimensions),
      })),
    }));
  // Order-independent: rules are a set, not a sequence.
  exclusionRules.sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));

  // Omit the key entirely when it contributes nothing, so a disabled/absent
  // config hashes identically to a pre-feature build (no spurious re-roll);
  // only an active config shifts the signature.
  const marketplace = marketplaceForSignature(input.marketplaceAttribution);
  // Same for the provider's projection: revision 0 adds nothing, so a
  // provider's revision bump re-rolls its rollups alone.
  const projectionRevision = SOURCE_PROJECTION_REVISION[input.providerType];

  return sha256Hex(canonicalJson({
    schemaVersion: ROLLUP_SCHEMA_VERSION,
    builtinDims,
    tagDims,
    costMetric,
    exclusionRules,
    ...(marketplace === null ? {} : { marketplaceAttribution: marketplace }),
    ...(shortDescriptionCut === null ? {} : { shortDescriptionLength: shortDescriptionCut }),
    ...(projectionRevision === 0 ? {} : { sourceProjection: { providerType: input.providerType, revision: projectionRevision } }),
    orgAccountsDigest,
  }));
}

/** Normalized digest of org-accounts.json. Captures only the fields that feed
 *  the BAKED account-fallback tag projection (id, ouPath, tags) — NOT the
 *  account `name`, which is resolved post-query for display and updates
 *  immediately. Sorts accounts by id and tag keys so cosmetic JSON reordering
 *  or whitespace never spuriously invalidates the rollup. */
export function computeOrgAccountsDigest(rawJson: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(rawJson); } catch { return sha256Hex('invalid'); }
  const accounts = (parsed as { accounts?: unknown } | null)?.accounts;
  if (!Array.isArray(accounts)) return sha256Hex('empty');
  const normalized = accounts
    .map((a): { id: string; ouPath: string; tags: Record<string, string> } | null => {
      if (typeof a !== 'object' || a === null) return null;
      const rec = a as Record<string, unknown>;
      const id = typeof rec['id'] === 'string' ? rec['id'] : '';
      const ouPath = typeof rec['ouPath'] === 'string' ? rec['ouPath'] : '';
      const tags: Record<string, string> = {};
      const t = rec['tags'];
      if (typeof t === 'object' && t !== null) {
        for (const [k, v] of Object.entries(t as Record<string, unknown>)) {
          if (typeof v === 'string') tags[k] = v;
        }
      }
      return { id, ouPath, tags };
    })
    .filter((x): x is { id: string; ouPath: string; tags: Record<string, string> } => x !== null)
    .sort((a, b) => a.id.localeCompare(b.id));
  return sha256Hex(canonicalJson(normalized));
}
