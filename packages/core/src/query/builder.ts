import type { BuiltInDimension, DimensionsConfig, ProviderType, TagDimension } from '../types/config.js';
import type { CostQueryParams, DailyCostsParams, DateRange, FilterMap, Granularity, TrendQueryParams, MissingTagsParams, EntityDetailParams } from '../types/query.js';
import { DEFAULT_PLACEHOLDER_PATTERNS } from '../types/query.js';
import type { DimensionId, ProviderName } from '../types/branded.js';
import { tagDimColumn, tagSqlColumn } from '../types/branded.js';
import { OU_PATH_SOURCE_KEY } from '../types/config.js';
import type { ConversionCurrency } from '../types/currency.js';
import type { CostMetric, CostScopeConfig, ExclusionRule, MarketplaceAttributionConfig, MarketplaceAttributionRule } from '../types/cost-scope.js';
import { DEFAULT_COST_METRIC, isDraftCondition } from '../types/cost-scope.js';
import { buildAliasSqlCase, normalizeTagValue, resolveAlias } from '../normalize/normalize.js';
import { costExprFor, isUsageOnlyMetric, USAGE_ONLY_METRIC_CHARGE_CATEGORIES } from './cost-metric.js';
import { QueryBuilder, type ParameterizedQuery } from './parameterized.js';
import { assertBillingPeriod, assertDateString, assertHourString, assertSafeColumnIdentifier, assertTier, isSafeColumnIdentifier, SecurityError } from './identifier-validator.js';
import { rollupGrainColumns, rollupGrainDimensions } from '../rollup/grain.js';
import { RESOURCE_ROLLUP_KEY_COLUMNS, resourceRollupDimensionColumns } from '../rollup/resource-rollup.js';
import { sqlEscapeString, sqlStringLiteral } from './sql-escape.js';
import { previousTrendPeriod, trendPercentChangeSql } from './trend-change.js';
import { providerColumnExprs, USD_RATE_COLUMN, usableUsdRateSql, usdAmountExpr, withNullableColumns, withOptionalSourceColumns } from './provider-projection.js';
import { namesShortDescription, shortDescriptionSource } from './short-description.js';
import { shortDescriptionLength } from '../config/short-description-length.js';
import type { NullableColumn } from './provider-projection.js';
import { periodDaysKnown, periodsForRange } from './period-days.js';
import type { PeriodDays } from './period-days.js';

export { computePeriodsInRange } from './period-days.js';

/** Label for rows whose SubAccountId is NULL. FOCUS allows a null SubAccountId
 *  and GCP emits it for charges not tied to a project (account-level taxes,
 *  fees, adjustments). Projecting NULL raw made the account entity render blank
 *  and, because the entity join and drill-down filters can never match a NULL,
 *  its detail view came back empty. A sentinel keeps the row labelled, grouped,
 *  filterable, and drillable. It cannot collide with a real account id. */
export const NO_ACCOUNT_SENTINEL = '(no account)';

/** `ChargePeriodStart` as a naive TIMESTAMP holding its UTC wall-clock time:
 *  what `usage_date` and `usage_hour` are cut from. AWS writes the column
 *  tz-aware (Parquet isAdjustedToUTC=1), and `::DATE` or `::TIMESTAMP` on a
 *  TIMESTAMP WITH TIME ZONE resolves in the session time zone, which DuckDB
 *  takes from the machine: a 23:00 UTC row billed on the next day east of UTC,
 *  a 05:00 UTC one on the day before west of it. Epoch microseconds are the
 *  same for a tz-aware column and for the naive UTC TIMESTAMP that GCP sync
 *  writes, so this reads both in UTC whatever the session zone; `AT TIME ZONE
 *  'UTC'` would shift the naive one. */
export const CHARGE_PERIOD_START_UTC_SQL = 'make_timestamp(epoch_us(ChargePeriodStart))';

function assertFiniteNumber(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Query parameter "${name}" must be a non-negative finite number, got ${String(value)}`);
  }
}

export { sqlEscapeString, sqlStringLiteral };

/** Build a SQL IN-list. Uses placeholders when a QueryBuilder is provided;
 *  otherwise falls back to escaped string literals (for exported helpers
 *  like `buildRuleMatchExpr` that may be called without a QueryBuilder). */
function buildSqlList(values: readonly string[], qb?: QueryBuilder): string {
  if (qb !== undefined) {
    return values.map(v => qb.addParam(v)).join(', ');
  }
  return values.map(v => `'${sqlEscapeString(v)}'`).join(', ');
}

export interface ResolvedDimension {
  readonly fieldExpr: string;
  readonly rawField: string;
  /** The backing dim, when the id resolves to a known built-in or tag.
   *  Carries `normalize` and `aliases` so callers that compare literal
   *  values against the CASE-wrapped field expression can apply the
   *  same transformation to their values and stay in agreement. */
  readonly dim: BuiltInDimension | TagDimension | null;
}

/** Resolve a dimension id to its SQL field expression, or null when the id
 *  matches neither a built-in nor a tag dimension. This (and its throwing
 *  wrapper `resolveField`) is the ONLY sanctioned way to turn a
 *  renderer/config-supplied dimension id into SQL — an unresolved id must
 *  never be interpolated as-is. */
export function tryResolveField(dimensionId: DimensionId, dimensions: DimensionsConfig): ResolvedDimension | null {
  const builtIn = dimensions.builtIn.find(d => d.name === dimensionId);
  if (builtIn !== undefined) {
    // `field` is interpolated bare into every filter, group-by, exclusion rule
    // and missing-tags SELECT that resolves through here. Config load already
    // rejects a non-identifier, but this function is exported and some
    // configs reach it unvalidated, so the check lives at the producer too.
    // (Not inside buildAliasSqlCase: that receives expressions, not columns.)
    assertSafeColumnIdentifier(builtIn.field, `built-in dimension "${String(builtIn.name)}" field`);
    // Built-ins now support normalize + aliases just like tags; apply them at
    // query time via the same CASE/LOWER(...) machinery.
    const fieldExpr = buildAliasSqlCase(builtIn.field, builtIn);
    return { fieldExpr, rawField: builtIn.field, dim: builtIn };
  }

  // The id is matched case-sensitively here (JS), but the column comes from
  // tagSqlColumn: DuckDB would read `tag_STAGE` and `tag_stage` as one column.
  const tag = dimensions.tags.find(d => tagDimColumn(d) === dimensionId);
  if (tag !== undefined) {
    const rawField = tagSqlColumn(tag);
    return { fieldExpr: buildAliasSqlCase(rawField, tag), rawField, dim: tag };
  }

  return null;
}

/** Apply the same normalize + alias transformation that `buildAliasSqlCase`
 *  bakes into the field expression, but to a literal value on the JS side.
 *  Required when the SQL compares a normalized/alias-resolved column
 *  against hard-coded values like the built-in rules' service codes — the
 *  values need to be moved into the same namespace as the column output or
 *  the match will silently miss. */
function normalizeRuleValue(value: string, dim: BuiltInDimension | TagDimension | null): string {
  if (dim === null) return value;
  const normalized = normalizeTagValue(value, dim.normalize);
  return resolveAlias(normalized, dim.aliases);
}

/** Like `tryResolveField`, but throws `SecurityError` for unknown ids —
 *  use this whenever the resolved expression is interpolated into SQL. */
export function resolveField(dimensionId: DimensionId, dimensions: DimensionsConfig): ResolvedDimension {
  const resolved = tryResolveField(dimensionId, dimensions);
  if (resolved !== null) return resolved;
  throw new SecurityError(
    `Unknown dimension "${dimensionId}" — not found in dimensions config. ` +
    `This prevents SQL injection via untrusted identifiers.`
  );
}

function buildValueMatchClause(
  resolved: ResolvedDimension,
  values: readonly string[],
  accountReverseMap: ReadonlyMap<string, readonly string[]> | undefined,
  qb: QueryBuilder,
): string {
  const expanded = tryExpandAccountIds(values, resolved.rawField, accountReverseMap, qb);
  if (expanded !== null) return expanded;

  const first = values[0];
  if (values.length === 1 && first !== undefined) {
    const placeholder = qb.addParam(first);
    return `${resolved.fieldExpr} = ${placeholder}`;
  }
  const list = buildSqlList(values, qb);
  return `${resolved.fieldExpr} IN (${list})`;
}

/** The rows a filter's values keep. '' is the value of the group of rows with
 *  none, so it keeps all of them (missingValueSql): a tag the resource lacks
 *  is NULL, which `= ''` would drop. */
function buildSingleFilterClause(
  resolved: ResolvedDimension,
  values: readonly string[],
  accountReverseMap: ReadonlyMap<string, readonly string[]> | undefined,
  qb: QueryBuilder,
): string {
  const present = values.filter(v => v !== '');
  if (present.length === values.length) return buildValueMatchClause(resolved, values, accountReverseMap, qb);
  const missing = missingValueSql(resolved);
  if (present.length === 0) return missing;
  return `(${buildValueMatchClause(resolved, present, accountReverseMap, qb)} OR ${missing})`;
}

/** One parameterized WHERE clause per non-empty filter entry. Dimension ids
 *  resolve through `resolveField` (unknown ids throw SecurityError), account
 *  display names expand to their ids via `accountReverseMap`, every value is
 *  bound on `qb`, and '' keeps the rows with no value (NULL or ''). */
export function buildFilterClauses(
  filters: FilterMap,
  dimensions: DimensionsConfig,
  accountReverseMap: ReadonlyMap<string, readonly string[]> | undefined,
  qb: QueryBuilder,
): string[] {
  const clauses: string[] = [];
  for (const [dimId, values] of Object.entries(filters)) {
    if (values === undefined || values.length === 0) continue;
    const resolved = resolveField(dimId as DimensionId, dimensions);
    clauses.push(buildSingleFilterClause(resolved, values, accountReverseMap, qb));
  }
  return clauses;
}

/** Try to expand account display-names back to raw IDs via the reverse map.
 *  Returns the SQL fragment if expansion was used, or null to fall through. */
function tryExpandAccountIds(
  values: readonly string[],
  rawField: string,
  accountReverseMap: ReadonlyMap<string, readonly string[]> | undefined,
  qb: QueryBuilder | undefined,
): string | null {
  if (rawField !== 'account_id' || accountReverseMap === undefined) return null;
  const expandedIds = new Set<string>();
  let usedReverse = false;
  for (const v of values) {
    const ids = accountReverseMap.get(v);
    if (ids !== undefined && ids.length > 0) {
      for (const id of ids) expandedIds.add(id);
      usedReverse = true;
    } else {
      expandedIds.add(v);
    }
  }
  if (!usedReverse) return null;
  const list = buildSqlList([...expandedIds], qb);
  return `${rawField} IN (${list})`;
}

/** The value a cost or trend group-by files a row under. Results read NULL as
 *  '', so a tag the resource lacks and a tag set to '' are one group, the one
 *  a filter on '' keeps (missingValueSql). Grouped bare, they came back as two
 *  rows read alike: where rows are kept per entity one was dropped, and the
 *  NULL one never joined its per-service breakdown. */
export function groupValueSql(resolved: ResolvedDimension): string {
  return `COALESCE(${resolved.fieldExpr}, '')`;
}

/** Rows with no value for the dimension: NULL (a tag the resource lacks) or ''
 *  (buildSource coalesces a missing built-in field to ''), read off the
 *  normalized/aliased expression the app displays and filters on: the rows a
 *  group-by files under ''. For the account, also NO_ACCOUNT_SENTINEL, which
 *  stands in for a NULL SubAccountId; checked on the raw column, where no
 *  normalize rule can have reshaped it. Never NULL. */
function missingValueSql(resolved: ResolvedDimension): string {
  const empty = `${groupValueSql(resolved)} = ''`;
  if (resolved.rawField !== 'account_id') return empty;
  return `(${empty} OR ${resolved.rawField} = '${NO_ACCOUNT_SENTINEL}')`;
}

/** SQL for one rule condition: true when the row's value is one of the
 *  condition's values or, with `matchMissing`, when it has none. Never NULL:
 *  `x IN (…)` is NULL when x is, and an exclusion's `NOT (NULL)` drops the row
 *  instead of keeping it — every untagged row, for a rule on a tag. Returns
 *  null when the condition should be skipped (nothing to match, unknown
 *  dimension). */
function buildConditionSql(
  cond: ExclusionRule['conditions'][number],
  dimensions: DimensionsConfig,
  accountReverseMap: ReadonlyMap<string, readonly string[]> | undefined,
  qb: QueryBuilder | undefined,
): string | null {
  const matchMissing = cond.matchMissing === true;
  if (isDraftCondition(cond)) return null;
  const resolved = tryResolveField(cond.dimensionId, dimensions);
  if (resolved === null) return null;
  const parts: string[] = [];
  if (cond.values.length > 0) {
    const membership = tryExpandAccountIds(cond.values, resolved.rawField, accountReverseMap, qb)
      ?? `${resolved.fieldExpr} IN (${buildSqlList(cond.values.map(v => normalizeRuleValue(v, resolved.dim)), qb)})`;
    parts.push(`COALESCE(${membership}, FALSE)`);
  }
  if (matchMissing) parts.push(missingValueSql(resolved));
  const sql = parts.join(' OR ');
  // Parenthesized: the rule ANDs its conditions, and AND binds tighter than OR.
  return parts.length > 1 ? `(${sql})` : sql;
}

/** What a condition on a dimension the config doesn't have does to its rule.
 *  `match-nothing` (exclusion rules): the rule matches no row. The dimension
 *  was dropped (no configured provider fills it) or deleted, and skipping
 *  just that AND-leg would exclude MORE than the rule says. `skip` (the
 *  Explorer's filters, whose columns include ones with no configured
 *  dimension, such as SKU Meter in a GCP-only workspace): the condition is
 *  left out. */
type UnknownDimensionCondition = 'match-nothing' | 'skip';

/** Build the positive match expression for a single rule (AND of conditions,
 *  OR within each condition's values). Used both for NOT-exclusion in queries
 *  and for the positive preview queries. Never NULL (see buildConditionSql).
 *  Returns null when the rule matches no row: none of its conditions has
 *  anything to match, or (`match-nothing`) one names a dimension the config
 *  doesn't have. */
export function buildRuleMatchExpr(
  rule: ExclusionRule,
  dimensions: DimensionsConfig,
  accountReverseMap?: ReadonlyMap<string, readonly string[]>,
  qb?: QueryBuilder,
  unknownDimension: UnknownDimensionCondition = 'match-nothing',
): string | null {
  // Checked before any condition binds a value on `qb`: an early return must
  // leave no parameter behind that the SQL never references.
  if (unknownDimension === 'match-nothing'
    && rule.conditions.some(c => !isDraftCondition(c) && tryResolveField(c.dimensionId, dimensions) === null)) {
    return null;
  }
  const conditionSqls: string[] = [];
  for (const cond of rule.conditions) {
    const sql = buildConditionSql(cond, dimensions, accountReverseMap, qb);
    if (sql !== null) conditionSqls.push(sql);
  }
  if (conditionSqls.length === 0) return null;
  return conditionSqls.join(' AND ');
}

/** The WHERE clauses that drop every row an enabled rule matches: one
 *  `NOT (…)` per enabled rule that resolves to SQL. Every query path builds
 *  its exclusions here. Live queries bind values on `qb`; the DDL builders
 *  (DuckDB can't prepare DDL) and the Explorer's literal WHERE pass none, which
 *  inlines them as escaped literals. */
export function buildExclusionClauses(
  rules: readonly ExclusionRule[],
  dimensions: DimensionsConfig,
  accountReverseMap?: ReadonlyMap<string, readonly string[]>,
  qb?: QueryBuilder,
): string[] {
  const clauses: string[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const matchExpr = buildRuleMatchExpr(rule, dimensions, accountReverseMap, qb);
    if (matchExpr !== null) clauses.push(`NOT (${matchExpr})`);
  }
  return clauses;
}

/**
 * Build the Parquet source subquery. Two modes:
 *   1. narrowed wildcard (periods provided): read_parquet on explicit month
 *      directories. Cuts Parquet footer reads for short-window queries.
 *   2. full wildcard (no periods): daily-*\/*.parquet. Original path.
 *
 * DuckDB errors when any glob in the list matches zero files — so callers
 * must pre-filter `periods` to months that actually exist on disk.
 */
function buildTagSelect(
  t: DimensionsConfig['tags'][number],
  needsOrgJoin: boolean,
): string {
  const colName = tagSqlColumn(t);
  const valueExpr = buildTagValueExpr(t, needsOrgJoin, colName);
  const wrapped = applyPathSegment(valueExpr, t.pathSegment);
  return `${wrapped} AS ${colName}`;
}

function buildTagValueExpr(
  t: DimensionsConfig['tags'][number],
  needsOrgJoin: boolean,
  colName: string,
): string {
  const hasResourceTag = t.tagName !== undefined && t.tagName.length > 0;
  const hasFallback = t.accountTagFallback !== undefined;

  // Account-source-only dimension: emit just the fallback column.
  if (!hasResourceTag) {
    if (needsOrgJoin && hasFallback) return `acct_tags.fallback_${colName}`;
    return 'NULL';
  }

  // FOCUS `Tags` map keys are the raw tag keys — no CUR-style `user_` prefix.
  const tagKey = sqlEscapeString(t.tagName ?? '');
  const tablePrefix = needsOrgJoin ? 'src.' : '';
  const resourceExpr = `element_at(${tablePrefix}Tags, '${tagKey}')[1]`;

  if (!hasFallback || !needsOrgJoin) return resourceExpr;

  const fallbackExpr = `acct_tags.fallback_${colName}`;
  if (t.missingValueTemplate !== undefined && t.missingValueTemplate.length > 0 && t.missingValueTemplate !== '{fallback}') {
    const parts = t.missingValueTemplate.split('{fallback}');
    const prefix = sqlEscapeString(parts[0] ?? '');
    const suffix = sqlEscapeString(parts[1] ?? '');
    const formatted = `'${prefix}' || ${fallbackExpr} || '${suffix}'`;
    return `COALESCE(NULLIF(${resourceExpr}, ''), ${formatted})`;
  }
  return `COALESCE(NULLIF(${resourceExpr}, ''), ${fallbackExpr})`;
}

function applyPathSegment(expr: string, pathSegment: { separator: string; index: number } | undefined): string {
  if (pathSegment === undefined) return expr;
  // `index` is interpolated as a bare number. Config load enforces a non-zero
  // integer; re-check here so a fractional / NaN / zero index from an
  // unvalidated config can never reach the SQL.
  if (!Number.isInteger(pathSegment.index) || pathSegment.index === 0) {
    throw new SecurityError(
      `Invalid pathSegment.index ${String(pathSegment.index)} - must be a non-zero integer. ` +
      `This prevents SQL injection via untrusted configs.`
    );
  }
  const sep = sqlEscapeString(pathSegment.separator);
  // DuckDB's split_part is 1-based and supports negative indices (-1 = last).
  // NULLIF guards against returning the empty string when the segment index
  // is out of range (split_part returns '' rather than NULL in that case).
  return `NULLIF(split_part(${expr}, '${sep}', ${String(pathSegment.index)}), '')`;
}

/** One provider's contribution to a query source. `periods` follows the
 *  pre-#516 single-provider contract: an explicit list produces per-month
 *  globs, an empty list the tier wildcard (see `buildParquetSource`). `type`
 *  picks how the provider's columns are read (`providerColumnExprs`). */
export interface ProviderSourceBranch {
  readonly name: ProviderName;
  readonly type: ProviderType;
  readonly periods?: readonly string[] | undefined;
  /** Convert the branch's amounts (`cost`, `list_cost`) to this currency
   *  with the rate in its own files (`USD_RATE_COLUMN`). Carried over from
   *  the provider's `ProviderSourceSpec`. */
  readonly convertTo?: ConversionCurrency | undefined;
}

/** One provider's query-time context: its type and what's on disk for the
 *  queried tier. Which billing periods a query's date range reads is worked
 *  out per provider (`periodsForRange`) — DuckDB errors on globs matching zero
 *  files, and providers sync independently. */
export interface ProviderSourceSpec {
  readonly name: ProviderName;
  readonly type: ProviderType;
  readonly availablePeriods?: readonly string[] | undefined;
  /** The UTC days each month of `availablePeriods` holds rows of. A period's
   *  files hold days of other months too, so a range reads by these, not by
   *  the months it touches. Without them a range reads the months it touches
   *  only (see `periodsForRange`). */
  readonly periodDays?: PeriodDays | undefined;
  /** The billing currencies of the provider's daily files (ISO 4217 codes),
   *  for `workspaceCurrencyOf`; not read for the hourly tier. */
  readonly billingCurrencies?: readonly string[] | undefined;
  /** The billing currencies, among `billingCurrencies`, of rows that carry
   *  no usable exchange rate: amounts in them cannot be converted
   *  (`currencyConversionPlan`). Not read where nothing asks for it. */
  readonly ratelessCurrencies?: readonly string[] | undefined;
  /** Set where the workspace mixes currencies and this provider's amounts
   *  are converted for it to add up in one (`currencyConversionPlan`): every
   *  raw read of the provider then converts them (`buildSource`). */
  readonly convertTo?: ConversionCurrency | undefined;
}

export interface BuildSourceOptions {
  readonly dataDir: string;
  readonly tier: string;
  readonly dimensions: DimensionsConfig;
  readonly orgAccountsPath?: string | undefined;
  /** Every configured provider contributing to this source, in config order.
   *  One branch per provider; multiple branches are UNION ALLed. */
  readonly providers: readonly ProviderSourceBranch[];
  readonly costMetric?: CostMetric | undefined;
  /** When true, tags with accountTagFallback also emit a raw_<col> column
   *  containing the resource-level value before COALESCE fallback. Used by
   *  the missing-tags query to detect truly untagged resources. */
  readonly includeRawTags?: boolean | undefined;
  /** When true, omits columns only needed by Explorer/aggregated-table:
   *  description (and short_description with it), usage_amount, list_cost.
   *  Used by the materialized base to keep the in-memory table small. */
  readonly slim?: boolean | undefined;
  /** False leaves `short_description` out of the source, with the join
   *  behind it. For a query that names no such column and that DuckDB keeps
   *  the unread join under: one that lists rows, or aggregates over more than
   *  a plain GROUP BY (see `shortDescriptionSource`). Ask
   *  `namesShortDescription` with everything the query writes around the
   *  source. */
  readonly shortDescription?: boolean | undefined;
  /** Re-attributes empty-x_ServiceCode AWS Marketplace rows to a real
   *  service (and, on the `list` metric, swaps the $0 list price for billed
   *  cost). Omitted/disabled → raw FOCUS attribution. */
  readonly marketplaceAttribution?: MarketplaceAttributionConfig | undefined;
  /** When true, adds what the commitment queries read and no other query
   *  does (see `commitmentSelects`): the effective and contracted cost side
   *  by side, whatever `costMetric` backs `cost`, the commitment each row
   *  belongs to, its pricing unit, its charge period, how often the charge
   *  recurs and the id of its price. */
  readonly commitmentColumns?: boolean | undefined;
}

/** The raw columns behind `commitmentColumns` that a provider's files may
 *  lack: FOCUS lets a provider without commitment discounts leave the
 *  `CommitmentDiscount*` family out, and the app's ingest contract asks for
 *  none of `PricingUnit`, `ChargePeriodEnd`, `ChargeFrequency` and
 *  `SkuPriceId`. A file without one reads NULL. */
const COMMITMENT_NULLABLE_COLUMNS: readonly NullableColumn[] = [
  { name: 'CommitmentDiscountId', type: 'VARCHAR' },
  { name: 'CommitmentDiscountType', type: 'VARCHAR' },
  { name: 'PricingUnit', type: 'VARCHAR' },
  { name: 'ChargePeriodEnd', type: 'TIMESTAMP' },
  { name: 'ChargeFrequency', type: 'VARCHAR' },
  { name: 'SkuPriceId', type: 'VARCHAR' },
];

/** The end of a row's charge period, in UTC like its start (see
 *  `CHARGE_PERIOD_START_UTC_SQL`) and always after it. An end written as the
 *  period's last second (AWS dates a reservation's monthly line to 23:59:59)
 *  is taken to the minute that follows, so a month's line covers its days
 *  whole. A row without a usable end is taken to last a day. */
function chargePeriodEndUtcSql(prefix: string): string {
  const end = `date_trunc('minute', make_timestamp(epoch_us(${prefix}ChargePeriodEnd)) + INTERVAL 59 SECOND)`;
  return `CASE WHEN ${end} > ${CHARGE_PERIOD_START_UTC_SQL} THEN ${end} ELSE ${CHARGE_PERIOD_START_UTC_SQL} + INTERVAL 1 DAY END`;
}

/** `amount` is how a branch states an amount in its own currency: converted
 *  like `cost` on a branch that converts, so the commitment figures of a
 *  workspace that mixes currencies add up in one. */
function commitmentSelects(prefix: string, amount: (expr: string) => string): string {
  return `
      ${amount(`COALESCE(${prefix}EffectiveCost, 0)`)} AS effective_cost,
      ${amount(`COALESCE(${prefix}ContractedCost, 0)`)} AS contracted_cost,
      COALESCE(${prefix}CommitmentDiscountId, '') AS commitment_id,
      COALESCE(${prefix}CommitmentDiscountType, '') AS commitment_type,
      COALESCE(${prefix}PricingUnit, '') AS pricing_unit,
      COALESCE(${prefix}ChargeFrequency, '') AS charge_frequency,
      COALESCE(${prefix}SkuPriceId, '') AS sku_price_id,
      ${CHARGE_PERIOD_START_UTC_SQL} AS charge_start,
      ${chargePeriodEndUtcSql(prefix)} AS charge_end,`;
}

/** Active marketplace rules: only when enabled, dropping malformed entries. */
function activeMarketplaceRules(
  cfg: MarketplaceAttributionConfig | undefined,
): readonly MarketplaceAttributionRule[] {
  if (!cfg?.enabled) return [];
  return cfg.rules.filter(r => r.service.length > 0 && r.operations.length > 0);
}

/** SQL predicate matching any active rule's Marketplace rows (empty
 *  x_ServiceCode + matching operation). Null when nothing is active. */
function marketplaceMatchPredicate(
  prefix: string,
  rules: readonly MarketplaceAttributionRule[],
): string | null {
  if (rules.length === 0) return null;
  const ops = [...new Set(rules.flatMap(r => r.operations))]
    .map(o => `'${sqlEscapeString(o)}'`)
    .join(', ');
  return `COALESCE(${prefix}x_ServiceCode, '') = '' AND ${prefix}x_Operation IN (${ops})`;
}

/** Wraps the base service expression in a CASE that rewrites each rule's
 *  empty-servicecode Marketplace rows to its target service name. */
function marketplaceServiceExpr(
  prefix: string,
  base: string,
  rules: readonly MarketplaceAttributionRule[],
): string {
  if (rules.length === 0) return base;
  const branches = rules.map(r => {
    const ops = r.operations.map(o => `'${sqlEscapeString(o)}'`).join(', ');
    return `WHEN COALESCE(${prefix}x_ServiceCode, '') = '' AND ${prefix}x_Operation IN (${ops}) THEN '${sqlEscapeString(r.service)}'`;
  });
  return `CASE ${branches.join(' ')} ELSE ${base} END`;
}

/** Marketplace rows carry no public list price (`ListCost` is 0), so any
 *  expression keyed on it (the `list` metric, the `list_cost` column)
 *  reports them as free. Substitute billed cost — the only real figure AWS
 *  gives these rows — for matched rows. No-op when the predicate is null. */
function marketplaceListFallback(prefix: string, base: string, matchPredicate: string | null): string {
  if (matchPredicate === null) return base;
  return `CASE WHEN ${matchPredicate} THEN ${costExprFor('billed', prefix)} ELSE ${base} END`;
}

function buildRawTagSelects(dimensions: DimensionsConfig): string[] {
  const selects: string[] = [];
  for (const t of dimensions.tags) {
    if (t.accountTagFallback === undefined) continue;
    if (t.tagName === undefined || t.tagName.length === 0) continue;
    const tagKey = sqlEscapeString(t.tagName);
    const colName = tagSqlColumn(t);
    selects.push(`element_at(src.Tags, '${tagKey}')[1] AS raw_${colName}`);
  }
  return selects;
}

/** The column a branch that converts its amounts divides them by, or null
 *  for one that doesn't. A branch told to convert without a rate to do it
 *  with is a bug in the caller (`currencyConversionPlan` names no such
 *  provider): its amounts would pass as converted. */
function conversionRateColumn(branch: ProviderSourceBranch): string | null {
  if (branch.convertTo === undefined) return null;
  const column = USD_RATE_COLUMN[branch.type];
  if (column === null) {
    throw new Error(`Provider ${String(branch.name)} (${branch.type}) has no exchange rate to convert its amounts to ${branch.convertTo}`);
  }
  return column;
}

function buildParquetSource(
  dataDir: string,
  branch: ProviderSourceBranch,
  tier: string,
  extraNullable: readonly NullableColumn[] = [],
): string {
  // The path components land inside a single-quoted SQL glob literal, so each
  // untrusted-shaped one is validated at this interpolation site: tier and
  // every period must match their allow-list/pattern (provider names are
  // parse-validated at config load — see parseProviderName). dataDir comes
  // from Electron's userData path or a COSTGOBLIN_DATA_DIR /
  // COSTGOBLIN_USER_DATA_DIR override, never from renderer or config input;
  // it is still quote-escaped (sqlStringLiteral) so a profile path with an
  // apostrophe parses.
  assertTier(tier);
  // union_by_name unifies columns by name across files, filling absent columns
  // with NULL. FOCUS pins the core column set, but AWS adds x_ extension
  // columns over time, so a multi-month read can still span two export
  // revisions; without union_by_name DuckDB throws a Binder Error on any
  // read spanning a month that omits a referenced column.
  const rawRoot = `${dataDir}/${String(branch.name)}/raw`;
  const { periods } = branch;
  let read: string;
  if (periods !== undefined && periods.length > 0) {
    const paths = periods.map(p => {
      assertBillingPeriod(p);
      return sqlStringLiteral(`${rawRoot}/${tier}-${p}/*.parquet`);
    }).join(', ');
    read = `read_parquet([${paths}], union_by_name=true)`;
  } else {
    const wildcard = sqlStringLiteral(`${rawRoot}/${tier}-*/*.parquet`);
    read = `read_parquet(${wildcard}, union_by_name=true)`;
  }
  // A column absent from EVERY file is still a binder error: the columns a
  // provider's projection may find missing get their NULL fill here, and so
  // do the rate a converting branch divides by and the columns one kind of
  // query adds to the read.
  return withOptionalSourceColumns(read, branch.type, conversionRateColumn(branch), extraNullable);
}

function buildFromClause(
  parquetSource: string,
  dimensions: DimensionsConfig,
  orgAccountsPath: string,
): string {
  const fallbackSelects = dimensions.tags
    .filter(t => t.accountTagFallback !== undefined)
    .map(t => {
      const colName = tagSqlColumn(t);
      const fallback = t.accountTagFallback ?? '';
      if (fallback === OU_PATH_SOURCE_KEY) {
        return `ouPath AS fallback_${colName}`;
      }
      const fallbackKey = sqlEscapeString(fallback);
      return `tags->>'${fallbackKey}' AS fallback_${colName}`;
    });
  // Explicit schema rather than read_json_auto: an org sync that returns no
  // accounts writes `[]`, and older builds wrote rows without `ouPath`/`tags`.
  // Auto-detection infers no such columns there and every query fails with a
  // Binder Error; a fixed schema reads them as zero rows / NULL instead.
  return `${parquetSource} AS src
      LEFT JOIN (
        SELECT id, ${fallbackSelects.join(', ')}
        FROM read_json(${sqlStringLiteral(orgAccountsPath)}, format='array', columns={id: 'VARCHAR', tags: 'JSON', ouPath: 'VARCHAR'})
      ) AS acct_tags ON src.SubAccountId = acct_tags.id`;
}

export function buildSource(opts: BuildSourceOptions): string {
  const { dataDir, tier, dimensions, orgAccountsPath, providers, costMetric = DEFAULT_COST_METRIC, includeRawTags, slim, shortDescription } = opts;
  if (providers.length === 0) {
    throw new SecurityError('buildSource requires at least one provider branch');
  }
  const hasFallbacks = dimensions.tags.some(t => t.accountTagFallback !== undefined);
  const needsOrgJoin = hasFallbacks && orgAccountsPath !== undefined;

  const tagSelects = dimensions.tags.map(t => buildTagSelect(t, needsOrgJoin));
  if (includeRawTags === true && needsOrgJoin) {
    tagSelects.push(...buildRawTagSelects(dimensions));
  }
  const tagClause = tagSelects.length > 0 ? `,\n      ${tagSelects.join(',\n      ')}` : '';

  const dateExpr = tier === 'hourly'
    ? `${CHARGE_PERIOD_START_UTC_SQL}::DATE AS usage_date,\n      ${CHARGE_PERIOD_START_UTC_SQL} AS usage_hour`
    : `${CHARGE_PERIOD_START_UTC_SQL}::DATE AS usage_date`;

  const tablePrefix = needsOrgJoin ? 'src.' : '';

  // Marketplace re-attribution: matched rows get a real service name, and on
  // the `list` metric their $0 list price is replaced with billed cost (see
  // marketplaceListFallback).
  const mktRules = activeMarketplaceRules(opts.marketplaceAttribution);
  const mktMatch = marketplaceMatchPredicate(tablePrefix, mktRules);

  const serviceExpr = marketplaceServiceExpr(
    tablePrefix,
    `COALESCE(${tablePrefix}ServiceName, '')`,
    mktRules,
  );

  const listCostExpr = marketplaceListFallback(
    tablePrefix,
    costExprFor('list', tablePrefix),
    mktMatch,
  );
  // Per branch: one that converts its amounts divides them by its rate.
  const inBranchCurrency = (amount: string, rateColumn: string | null): string =>
    (rateColumn === null ? amount : usdAmountExpr(amount, rateColumn, tablePrefix));
  const flexColumns = (rateColumn: string | null): string => {
    if (slim === true) return '';
    return `
      COALESCE(${tablePrefix}ChargeDescription, '') AS description,
      COALESCE(${tablePrefix}ConsumedQuantity, 0) AS usage_amount,
      ${inBranchCurrency(listCostExpr, rateColumn)} AS list_cost,`;
  };
  const commitmentColumns = (rateColumn: string | null): string =>
    (opts.commitmentColumns === true ? commitmentSelects(tablePrefix, amount => inBranchCurrency(amount, rateColumn)) : '');

  // The rate-comparison metrics (`list` and `contracted`) report a rate applied
  // to usage that actually happened. Purchase/Tax/Credit rows have no retail
  // equivalent, and for `contracted` they double-count the commitment fee (see
  // USAGE_ONLY_METRIC_CHARGE_CATEGORIES). Restrict at the source level so every
  // downstream query (Explorer, custom views, MCP, materialized base) sees a
  // consistent slice.
  const usageOnlyCategoryLiterals = USAGE_ONLY_METRIC_CHARGE_CATEGORIES.map(t => `'${t}'`).join(', ');
  const metricWhere = isUsageOnlyMetric(costMetric)
    ? `\n    WHERE COALESCE(${tablePrefix}ChargeCategory, '') IN (${usageOnlyCategoryLiterals})`
    : '';

  // One SELECT branch per provider. Branches differ in the Parquet glob, the
  // injected constant `provider` column, and the columns whose raw source
  // differs by provider type (providerColumnExprs). The provider name is a
  // validated `ProviderName` (path- and quote-safe); escaping is defense in
  // depth.
  const orgJoinPath = needsOrgJoin ? orgAccountsPath : undefined;
  const costExpr = costMetric === 'list'
    ? marketplaceListFallback(tablePrefix, costExprFor(costMetric, tablePrefix), mktMatch)
    : costExprFor(costMetric, tablePrefix);
  const extraNullable = opts.commitmentColumns === true ? COMMITMENT_NULLABLE_COLUMNS : [];
  const reads = providers.map(branch => ({ branch, parquetSource: buildParquetSource(dataDir, branch, tier, extraNullable) }));
  const branches = reads.map(({ branch, parquetSource }) => {
    const fromClause = orgJoinPath !== undefined
      ? buildFromClause(parquetSource, dimensions, orgJoinPath)
      : parquetSource;
    const typed = providerColumnExprs(branch.type, tablePrefix);
    const rateColumn = conversionRateColumn(branch);

    return `SELECT
      '${sqlEscapeString(String(branch.name))}' AS provider,
      ${dateExpr},
      COALESCE(${tablePrefix}SubAccountId, '${NO_ACCOUNT_SENTINEL}') AS account_id,
      COALESCE(${tablePrefix}SubAccountName, '') AS account_name,
      ${typed.region} AS region,
      ${serviceExpr} AS service,
      COALESCE(${tablePrefix}x_ServiceCode, '') AS service_code,
      COALESCE(${tablePrefix}ServiceCategory, '') AS service_category,${flexColumns(rateColumn)}${commitmentColumns(rateColumn)}
      COALESCE(${tablePrefix}ResourceId, '') AS resource_id,
      ${inBranchCurrency(costExpr, rateColumn)} AS cost,
      COALESCE(${tablePrefix}ChargeCategory, '') AS charge_category,
      ${typed.pricingCategory} AS pricing_category,
      COALESCE(${tablePrefix}CommitmentDiscountStatus, '') AS commitment_status,
      COALESCE(${tablePrefix}x_Operation, '') AS operation,
      COALESCE(${tablePrefix}SkuMeter, '') AS sku_meter${tagClause}
    FROM ${fromClause}${metricWhere}`;
  });

  const union = branches.join('\n    UNION ALL\n    ');
  // A slim source has no description to shorten, and a caller can do without
  // the column.
  if (slim === true || shortDescription === false) {
    return `(
    ${union}
  )`;
  }
  return shortDescriptionSource(
    union,
    reads.map(({ branch, parquetSource }) => ({ name: String(branch.name), type: branch.type, read: parquetSource })),
    { maxLength: shortDescriptionLength(dimensions) },
  );
}

/** Resolve which providers contribute to a query and with which month globs.
 *  Per provider: the billing periods on disk that hold a day of the range
 *  (`periodsForRange`), preserving the single-provider contract — an
 *  undefined `availablePeriods` passes the range's months through, and a
 *  range no period on a non-empty disk holds falls back to the wildcard
 *  glob (empty `periods`). Providers with NO data on disk for the tier are
 *  dropped so their zero-match wildcard can't fail the whole union, and so
 *  are those whose day lists say they hold no day of the range: the wildcard
 *  would read every file they have, for nothing. Unless every provider is
 *  dropped, in which case all are kept so the query fails (or
 *  wildcard-scans) exactly like the pre-#516 single-provider code. */
function resolveProviderBranches(
  providers: readonly ProviderSourceSpec[],
  dateRange: { readonly start: string; readonly end: string },
): ProviderSourceBranch[] {
  const branches = providers.map((p): { branch: ProviderSourceBranch; hasData: boolean } => {
    const periods = periodsForRange(p, dateRange);
    const onDisk = p.availablePeriods === undefined || p.availablePeriods.length > 0;
    return {
      branch: { name: p.name, type: p.type, periods, convertTo: p.convertTo },
      hasData: onDisk && !(periods.length === 0 && periodDaysKnown(p)),
    };
  });
  const withData = branches.filter(b => b.hasData);
  return (withData.length > 0 ? withData : branches).map(b => b.branch);
}

/** One raw-source branch per provider with a billing period on disk holding
 *  a day of the range, each with those periods (`periodsForRange`), for a
 *  caller that builds its own source. Worked out PER provider: a shared list
 *  would hand a provider globs for months it doesn't have, and one zero-match
 *  glob fails the whole union (DuckDB IO error). A provider with nothing in
 *  range, or whose months on disk are not known, is dropped: an empty list
 *  means there is nothing to read. */
export function providerBranchesForRange(
  providers: readonly ProviderSourceSpec[],
  dateRange: { readonly start: string; readonly end: string },
): ProviderSourceBranch[] {
  return providers
    .map(p => ({ name: p.name, type: p.type, convertTo: p.convertTo, periods: p.availablePeriods === undefined ? [] : periodsForRange(p, dateRange) }))
    .filter(b => b.periods.length > 0);
}

interface DateRangeLike {
  readonly start: string;
  readonly end: string;
  readonly startHour?: string | undefined;
  readonly endHour?: string | undefined;
}

/** True when the range has both hour bounds set. Hour bounds are an additive
 *  refinement on top of the day-level start/end; they only kick in for
 *  hourly-tier queries (the daily Parquet files don't have usage_hour). */
function hasHourBounds(dateRange: DateRangeLike): boolean {
  return dateRange.startHour !== undefined && dateRange.endHour !== undefined;
}

/** When hour bounds are present, the query must read from the hourly tier so
 *  that usage_hour is available to filter on. Promote the requested tier
 *  accordingly. */
function effectiveTier(requestedTier: string, dateRange: DateRangeLike): string {
  return hasHourBounds(dateRange) ? 'hourly' : requestedTier;
}

/** WHERE expression for the date range. With hour bounds set we filter at the
 *  hour level (inclusive on both ends) — `usage_hour BETWEEN startHour AND endHour`.
 *  Without them we keep the cheaper day-level filter. Both forms use parameter
 *  placeholders so untrusted values stay out of the SQL string. */
function buildDateRangeWhere(qb: QueryBuilder, dateRange: DateRangeLike): string {
  if (dateRange.startHour !== undefined && dateRange.endHour !== undefined) {
    assertHourString(dateRange.startHour);
    assertHourString(dateRange.endHour);
    const sh = qb.addParam(dateRange.startHour);
    const eh = qb.addParam(dateRange.endHour);
    return `usage_hour BETWEEN ${sh}::TIMESTAMP AND ${eh}::TIMESTAMP`;
  }
  const s = qb.addParam(dateRange.start);
  const e = qb.addParam(dateRange.end);
  return `usage_date BETWEEN ${s} AND ${e}`;
}

interface CommonQueryArgs {
  readonly filters: FilterMap;
  readonly dateRange: DateRangeLike;
}

interface CommonQuerySetup {
  readonly qb: QueryBuilder;
  readonly filterClauses: string[];
  readonly exclusionClauses: string[];
  readonly source: string;
  readonly costMetric: CostMetric;
}

export interface QueryContextOptions {
  readonly dataDir: string;
  readonly dimensions: DimensionsConfig;
  readonly orgAccountsPath?: string | undefined;
  /** Configured providers contributing to queries, in config order. Each
   *  carries its own on-disk months. */
  readonly providers: readonly ProviderSourceSpec[];
  readonly accountReverseMap?: ReadonlyMap<string, readonly string[]> | undefined;
  readonly costScope?: CostScopeConfig | undefined;
  readonly materializedSource?: string | undefined;
}

/** `reads` is for a query DuckDB keeps the short-description join under (see
 *  `BuildSourceOptions.shortDescription`): everything the caller writes around
 *  the source besides the filter and exclusion clauses built here. The source
 *  then has `short_description` only when one of them names it. */
function setupQuery(
  params: CommonQueryArgs,
  tier: string,
  opts: QueryContextOptions,
  extraSourceOpts?: Partial<BuildSourceOptions>,
  reads?: readonly string[],
): CommonQuerySetup {
  const { dataDir, dimensions, orgAccountsPath, providers, accountReverseMap, costScope, materializedSource } = opts;
  const qb = new QueryBuilder();
  const filterClauses = buildFilterClauses(params.filters, dimensions, accountReverseMap, qb);
  const costMetric = costScope?.costMetric ?? DEFAULT_COST_METRIC;

  // The materialized base table is built at daily tier and lacks usage_hour,
  // so it can't satisfy hour-bounded queries. Fall through to a fresh hourly
  // Parquet read in that case.
  if (materializedSource !== undefined && !hasHourBounds(params.dateRange)) {
    return { qb, filterClauses, exclusionClauses: [], source: materializedSource, costMetric };
  }

  const exclusionClauses = costScope === undefined ? [] : buildExclusionClauses(costScope.rules, dimensions, accountReverseMap, qb);
  const branches = resolveProviderBranches(providers, params.dateRange);
  const resolvedTier = effectiveTier(tier, params.dateRange);
  const shortDescription = reads === undefined ? undefined : namesShortDescription([...reads, ...filterClauses, ...exclusionClauses]);
  const source = buildSource({ dataDir, tier: resolvedTier, dimensions, orgAccountsPath, providers: branches, costMetric, marketplaceAttribution: costScope?.marketplaceAttribution, shortDescription, ...extraSourceOpts });
  return { qb, filterClauses, exclusionClauses, source, costMetric };
}

export function buildCostQuery(
  params: CostQueryParams,
  opts: QueryContextOptions,
  topN: number = 5,
): ParameterizedQuery {
  assertFiniteNumber(topN, 'topN');
  const costTier = params.granularity === 'hourly' ? 'hourly' : 'daily';
  const { qb, filterClauses, exclusionClauses, source } = setupQuery(params, costTier, opts);
  const groupByResolved = resolveField(params.groupBy, opts.dimensions);

  const whereConditions = [
    buildDateRangeWhere(qb, params.dateRange),
    ...filterClauses,
    ...exclusionClauses,
  ];

  if (params.orgNodeValues !== undefined && params.orgNodeValues.length > 0) {
    const placeholders = params.orgNodeValues.map(v => qb.addParam(v)).join(', ');
    whereConditions.push(`${groupByResolved.fieldExpr} IN (${placeholders})`);
  }

  const topNPlaceholder = qb.addParam(topN);

  const sql = `
    WITH base AS (
      SELECT
        ${groupValueSql(groupByResolved)} AS entity,
        service,
        SUM(cost) AS cost
      FROM ${source}
      WHERE ${whereConditions.join(' AND ')}
      GROUP BY entity, service
    ),
    top_services AS (
      SELECT service
      FROM base
      GROUP BY service
      ORDER BY SUM(cost) DESC
      LIMIT ${topNPlaceholder}
    ),
    entity_totals AS (
      SELECT
        entity,
        SUM(cost) AS total_cost
      FROM base
      GROUP BY entity
    )
    SELECT
      et.entity,
      et.total_cost,
      b.service,
      COALESCE(b.cost, 0) AS service_cost
    FROM entity_totals et
    LEFT JOIN base b ON et.entity = b.entity AND b.service IN (SELECT service FROM top_services)
    ORDER BY et.total_cost DESC
  `.trim();

  return { sql, params: qb.build().params };
}

export function buildTrendQuery(
  params: TrendQueryParams,
  opts: QueryContextOptions,
): ParameterizedQuery {
  const { dataDir, dimensions, orgAccountsPath, providers, accountReverseMap, costScope, materializedSource } = opts;
  assertFiniteNumber(Number(params.deltaThreshold), 'deltaThreshold');
  const qb = new QueryBuilder();
  const groupByResolved = resolveField(params.groupBy, dimensions);
  const filterClauses = buildFilterClauses(params.filters, dimensions, accountReverseMap, qb);
  const costMetric = costScope?.costMetric ?? DEFAULT_COST_METRIC;

  const startDate = params.dateRange.start;
  const endDate = params.dateRange.end;

  let source: string;
  let exclusionClauses: string[];
  if (materializedSource === undefined) {
    exclusionClauses = costScope === undefined ? [] : buildExclusionClauses(costScope.rules, dimensions, accountReverseMap, qb);

    // Trend reads both the current period and the previous (same-duration)
    // period, so the source needs to cover the days of both spans. The previous
    // span ends the day before `startDate`: the two make one range.
    const branches = resolveProviderBranches(providers, { start: previousTrendPeriod(params.dateRange).start, end: endDate });
    // The aggregate below reads a CTE's computed column, and DuckDB keeps the
    // short-description join under that: the source has the column only when
    // the group-by, a filter or a rule names it.
    const shortDescription = namesShortDescription([groupByResolved.fieldExpr, ...filterClauses, ...exclusionClauses]);
    source = buildSource({ dataDir, tier: 'daily', dimensions, orgAccountsPath, providers: branches, costMetric, marketplaceAttribution: costScope?.marketplaceAttribution, shortDescription });
  } else {
    source = materializedSource;
    exclusionClauses = [];
  }

  const allFilterClauses = [...filterClauses, ...exclusionClauses];
  const filterWhere = allFilterClauses.length > 0 ? ` AND ${allFilterClauses.join(' AND ')}` : '';

  const startDatePlaceholder = qb.addParam(startDate);
  const endDatePlaceholder = qb.addParam(endDate);
  const deltaThresholdPlaceholder = qb.addParam(Number(params.deltaThreshold));

  // Single-scan approach: read the combined date range once and bucket rows
  // into current/previous via a CASE expression, avoiding scanning the
  // source twice.
  const sql = `
    WITH bucketed AS (
      SELECT
        ${groupValueSql(groupByResolved)} AS entity,
        CASE
          WHEN usage_date BETWEEN ${startDatePlaceholder} AND ${endDatePlaceholder} THEN 'current'
          ELSE 'previous'
        END AS period,
        cost
      FROM ${source}
      WHERE usage_date BETWEEN
        CAST(${startDatePlaceholder} AS DATE) - (DATEDIFF('day', CAST(${startDatePlaceholder} AS DATE), CAST(${endDatePlaceholder} AS DATE)) + 1) * INTERVAL '1 day'
        AND ${endDatePlaceholder}${filterWhere}
    ),
    agg AS (
      SELECT
        entity,
        SUM(CASE WHEN period = 'current' THEN cost ELSE 0 END) AS current_cost,
        SUM(CASE WHEN period = 'previous' THEN cost ELSE 0 END) AS previous_cost
      FROM bucketed
      GROUP BY entity
    )
    SELECT
      entity,
      current_cost,
      previous_cost,
      current_cost - previous_cost AS delta,
      ${trendPercentChangeSql('current_cost', 'previous_cost')} AS percent_change
    FROM agg
    WHERE ABS(current_cost - previous_cost) >= ${deltaThresholdPlaceholder}
    ORDER BY ABS(current_cost - previous_cost) DESC
  `.trim();

  return { sql, params: qb.build().params };
}

/**
 * Missing-tags classifier.
 *
 * Pass 1 (resources CTE): aggregate resource-bound usage line items by
 * resource_id. A resource is "tagged" if ANY of its line items in the window
 * has the target tag populated — tags can be added mid-month.
 *
 * Pass 2 (category_coverage CTE): per (service, service_category), compute the
 * cost-weighted ratio of cost that is tagged. A category with ratio = 0 is
 * "likely-untaggable": no resource in it has ever been tagged, so either AWS
 * doesn't allow it or the org never has. A category with ratio > 0 has proof
 * that it IS taggable, so untagged resources in it are "actionable".
 *
 * Returns one row per untagged resource with its category's tagged ratio and
 * bucket. The minCost threshold filters per-resource, after classification —
 * so a small untaggable resource is hidden the same way a small actionable
 * one is.
 */
export function buildMissingTagsQuery(
  params: MissingTagsParams,
  opts: QueryContextOptions,
): ParameterizedQuery {
  assertFiniteNumber(Number(params.minCost), 'minCost');
  const { qb, filterClauses, exclusionClauses, source } = setupQuery(params, 'daily', opts, { includeRawTags: true });
  const tagResolved = resolveField(params.tagDimension, opts.dimensions);

  // Use the raw_ column (before COALESCE fallback) when available, so that
  // resources with only an account-level fallback are still reported as untagged.
  const tagDim = tagResolved.dim !== null && !('field' in tagResolved.dim) ? tagResolved.dim : undefined;
  const hasRawColumn = tagDim?.accountTagFallback !== undefined && tagDim.tagName !== undefined && tagDim.tagName.length > 0 && opts.orgAccountsPath !== undefined;
  const tagCheckField = hasRawColumn ? `raw_${tagResolved.rawField}` : tagResolved.rawField;

  const whereConditions = [
    buildDateRangeWhere(qb, params.dateRange),
    // Resource-bound usage. In FOCUS, commitment-covered usage stays
    // ChargeCategory='Usage' (flagged via PricingCategory), so this covers
    // the CUR-era Usage/DiscountedUsage/SavingsPlanCoveredUsage slice.
    `charge_category = 'Usage'`,
    `resource_id IS NOT NULL AND resource_id != ''`,
    ...filterClauses,
    ...exclusionClauses,
  ];

  // Treat placeholder values (e.g. `unknown-cyber-security`, `none`, `n/a`)
  // as missing in addition to NULL and empty string. Without this, tagging
  // pipelines that backfill a placeholder to satisfy "non-empty" downstream
  // constraints would be counted as tagged and the gap would be understated.
  const placeholderPatterns = params.placeholderPatterns ?? DEFAULT_PLACEHOLDER_PATTERNS;
  const placeholderClauses = placeholderPatterns.map(pattern => {
    const placeholder = qb.addParam(pattern);
    return `${tagCheckField} NOT ILIKE ${placeholder}`;
  });
  const isTaggedExpr = [
    `${tagCheckField} IS NOT NULL`,
    `${tagCheckField} != ''`,
    ...placeholderClauses,
  ].join(' AND ');

  const sql = `
    WITH resources AS (
      SELECT
        account_id,
        account_name,
        service,
        service_category,
        resource_id,
        SUM(cost) AS cost,
        MAX(CASE WHEN ${isTaggedExpr} THEN 1 ELSE 0 END) AS has_tag,
        MAX(${tagResolved.rawField}) AS closest_owner
      FROM ${source}
      WHERE ${whereConditions.join(' AND ')}
      GROUP BY account_id, account_name, service, service_category, resource_id
    ),
    category_coverage AS (
      SELECT
        service,
        service_category,
        CASE
          WHEN SUM(cost) > 0 THEN SUM(CASE WHEN has_tag = 1 THEN cost ELSE 0 END) / SUM(cost)
          ELSE 0
        END AS tagged_ratio
      FROM resources
      GROUP BY service, service_category
    )
    SELECT
      r.account_id,
      r.account_name,
      r.resource_id,
      r.service,
      r.service_category,
      r.cost,
      r.closest_owner,
      c.tagged_ratio,
      CASE WHEN c.tagged_ratio > 0 THEN 'actionable' ELSE 'likely-untaggable' END AS bucket
    FROM resources r
    JOIN category_coverage c USING (service, service_category)
    WHERE r.has_tag = 0
    ORDER BY r.cost DESC
  `.trim();

  return { sql, params: qb.build().params };
}

/**
 * Non-resource cost: everything that's NOT a resource-bound Usage line.
 *   - charge_category != 'Usage': tax, support/commitment purchases,
 *     credits, adjustments.
 *   - resource_id empty on a Usage line: some data-transfer and misc charges
 *     are Usage but have no resource to attach tags to.
 *
 * Returns cost by (service, service_category, charge_category) for a sidebar
 * breakdown. These totals reconcile against the cost overview but are
 * inherently un-taggable at the resource level.
 */
export function buildNonResourceCostQuery(
  params: MissingTagsParams,
  opts: QueryContextOptions,
): ParameterizedQuery {
  const { qb, filterClauses, exclusionClauses, source } = setupQuery(params, 'daily', opts);

  const whereConditions = [
    buildDateRangeWhere(qb, params.dateRange),
    `(charge_category != 'Usage' OR resource_id IS NULL OR resource_id = '')`,
    ...filterClauses,
    ...exclusionClauses,
  ];

  const sql = `
    SELECT
      service,
      service_category,
      charge_category,
      SUM(cost) AS cost
    FROM ${source}
    WHERE ${whereConditions.join(' AND ')}
    GROUP BY service, service_category, charge_category
    HAVING SUM(cost) > 0
    ORDER BY cost DESC
  `.trim();

  return { sql, params: qb.build().params };
}

const USAGE_DATE_BUCKETS: Record<'daily' | 'weekly' | 'monthly', string> = {
  daily: 'usage_date',
  weekly: "CAST(date_trunc('week', usage_date) AS DATE)",
  monthly: "CAST(date_trunc('month', usage_date) AS DATE)",
};

/** SQL for the bucket a daily-tier row is grouped into: its own day, its ISO
 *  week's Monday or its month's first day. `usage_date` is already a UTC
 *  billing day (see `CHARGE_PERIOD_START_UTC_SQL`), so the bucket does not
 *  move with the DuckDB session's zone. The expression comes from a closed
 *  lookup, never from a caller string. Hourly has no bucket here: the hourly
 *  tier keeps its own hour expression. */
export function usageDateBucketExpr(granularity: Granularity | undefined): string {
  if (granularity === 'weekly') return USAGE_DATE_BUCKETS.weekly;
  if (granularity === 'monthly') return USAGE_DATE_BUCKETS.monthly;
  return USAGE_DATE_BUCKETS.daily;
}

export function buildDailyCostsQuery(
  params: DailyCostsParams,
  opts: QueryContextOptions,
): ParameterizedQuery {
  const dailyTier = params.granularity === 'hourly' ? 'hourly' : 'daily';
  const resolvedTier = effectiveTier(dailyTier, params.dateRange);
  const { qb, filterClauses, exclusionClauses, source } = setupQuery(params, dailyTier, opts);
  const groupByResolved = resolveField(params.groupBy, opts.dimensions);

  const whereConditions = [
    buildDateRangeWhere(qb, params.dateRange),
    ...filterClauses,
    ...exclusionClauses,
  ];

  // Round mid-hour fee timestamps (recurring fees, Tax, etc.)
  // to the nearest hour boundary so they land in a single bucket alongside
  // hour-aligned Usage rows instead of polluting the histogram.
  const dateExpr = resolvedTier === 'hourly'
    ? "strftime(date_trunc('hour', usage_hour + INTERVAL '30 minutes'), '%Y-%m-%d %H:00')"
    : `${usageDateBucketExpr(params.granularity)}::VARCHAR`;

  const sql = `
    SELECT
      ${dateExpr} AS date,
      ${groupByResolved.fieldExpr} AS group_name,
      SUM(cost) AS cost
    FROM ${source}
    WHERE ${whereConditions.join(' AND ')}
    GROUP BY date, group_name
    ORDER BY date, cost DESC
  `.trim();

  return { sql, params: qb.build().params };
}

/** The most dimensions one digest scan groups by. Each adds a grouping set
 *  to a single pass over the source. */
export const MAX_DIGEST_SCAN_DIMENSIONS = 24;

export interface DigestScanParams {
  readonly dateRange: DateRange;
  /** The dimensions to break each day down by, one after the other (not
   *  crossed). */
  readonly dimensionIds: readonly DimensionId[];
  /** Keep a dimension value only when its costs over the range, sign
   *  dropped, add up to at least this many dollars … */
  readonly minEntityTotal: number;
  /** … and to at least this share of the range's median day. A value that
   *  cannot reach the smallest change the digest lists cannot move by it
   *  either, so the floor drops nothing the digest would show while keeping
   *  a dimension of many small values from flooding the result. */
  readonly minEntityShare: number;
}

/** The output column holding dimension `index`'s value in a digest scan row. */
export function digestScanColumn(index: number): string {
  return `d${String(index)}`;
}

/** Per-day cost for every value of every listed dimension, plus the per-day
 *  total, in ONE pass over the source (GROUPING SETS): N separate queries
 *  would scan the raw files N times where no rollup serves the range.
 *
 *  A row carries a value in exactly one `d<i>` column (`digestScanColumn`),
 *  the dimension it belongs to; the others are NULL. A row with every `d<i>`
 *  NULL is the day's total. Values are read through `groupValueSql`, so a
 *  missing value is '' and never NULL. */
export function buildDigestScanQuery(
  params: DigestScanParams,
  opts: QueryContextOptions,
): ParameterizedQuery {
  if (params.dimensionIds.length > MAX_DIGEST_SCAN_DIMENSIONS) {
    throw new SecurityError(`A digest scan groups by at most ${String(MAX_DIGEST_SCAN_DIMENSIONS)} dimensions.`);
  }
  assertFiniteNumber(params.minEntityTotal, 'minEntityTotal');
  assertFiniteNumber(params.minEntityShare, 'minEntityShare');
  const resolved = params.dimensionIds.map((id) => resolveField(id, opts.dimensions));
  const columns = resolved.map((_, i) => digestScanColumn(i));
  const projections = resolved.map((r, i) => `CAST(${groupValueSql(r)} AS VARCHAR) AS ${digestScanColumn(i)}`);
  // Grouping sets are more than a plain GROUP BY: DuckDB keeps the
  // short-description join under them, so the source has that column only
  // when a dimension of the scan reads it.
  const { qb, exclusionClauses, source } = setupQuery({ filters: {}, dateRange: params.dateRange }, 'daily', opts, undefined, projections);
  const where = [buildDateRangeWhere(qb, params.dateRange), ...exclusionClauses];
  const sets = ['(usage_day)', ...columns.map((c) => `(usage_day, ${c})`)];
  const minTotal = qb.addParam(params.minEntityTotal);
  const minShare = qb.addParam(params.minEntityShare);
  const columnList = columns.map((c) => `, ${c}`).join('');
  // The day's total is its own partition (every d<i> NULL) and is always
  // kept: it marks the day as one that has data.
  const isTotal = columns.length === 0 ? 'TRUE' : columns.map((c) => `${c} IS NULL`).join(' AND ');
  const partition = columns.length === 0 ? '' : `PARTITION BY ${columns.join(', ')}`;

  const sql = `
    WITH base AS (
      SELECT usage_date AS usage_day${projections.map((p) => `, ${p}`).join('')}, cost
      FROM ${source}
      WHERE ${where.join(' AND ')}
    ),
    per_day AS (
      SELECT usage_day::VARCHAR AS date${columnList}, SUM(cost) AS cost
      FROM base
      GROUP BY GROUPING SETS (${sets.join(', ')})
    ),
    floor AS (
      SELECT GREATEST(CAST(${minTotal} AS DOUBLE), CAST(${minShare} AS DOUBLE) * COALESCE(MEDIAN(ABS(cost)), 0)) AS min_total
      FROM per_day
      WHERE ${isTotal}
    )
    SELECT date${columnList}, cost
    FROM per_day
    QUALIFY (${isTotal}) OR SUM(ABS(cost)) OVER (${partition}) >= (SELECT min_total FROM floor)
    ORDER BY date
  `.trim();

  return { sql, params: qb.build().params };
}

export interface BaselineDiscoveryParams {
  readonly dateRange: DateRange;
  readonly filters: FilterMap;
  /** Built-in dimension ids that form the discovery grain (the tuple key). */
  readonly grainDimensionIds: readonly DimensionId[];
  /** Keep only tuples whose total cost over the window is at least this much. */
  readonly minTotalCost: number;
}

/** Enumerate per-day cost series for every distinct tuple over the discovery
 *  grain, restricted to tuples whose window total clears `minTotalCost`. Each
 *  grain dimension is projected under its physical column name so the caller
 *  can rebuild the tuple. Uses the same source/exclusion machinery as the cost
 *  queries, so it hits the rollup cache when the grain columns are in-grain. */
export function buildBaselineDiscoveryQuery(
  params: BaselineDiscoveryParams,
  opts: QueryContextOptions,
): ParameterizedQuery {
  if (params.grainDimensionIds.length === 0) {
    throw new SecurityError('Baseline discovery requires at least one grain dimension.');
  }
  assertFiniteNumber(params.minTotalCost, 'minTotalCost');
  const { qb, filterClauses, exclusionClauses, source } = setupQuery(
    { filters: params.filters, dateRange: params.dateRange },
    'daily',
    opts,
  );
  const resolved = params.grainDimensionIds.map((id) => resolveField(id, opts.dimensions));
  for (const r of resolved) {
    if (!isSafeColumnIdentifier(r.rawField)) {
      throw new SecurityError(`Unsafe grain column "${r.rawField}" in baseline discovery.`);
    }
  }
  const dimCols = resolved.map((r) => r.rawField);
  const dimSelects = resolved.map((r) => `${r.fieldExpr} AS ${r.rawField}`);
  // Group on the normalize/alias expressions, not the raw columns — `AS service`
  // shadows the base column, so `GROUP BY service` would bind to the un-normalized
  // value and split aliased variants apart (and the projected normalized value
  // would collide). Grouping by fieldExpr matches buildDailyCostsQuery's group_name.
  const dimGroupExprs = resolved.map((r) => r.fieldExpr);
  const whereConditions = [
    buildDateRangeWhere(qb, params.dateRange),
    ...filterClauses,
    ...exclusionClauses,
  ];
  const minLiteral = String(params.minTotalCost);
  const joinOn = dimCols.map((c) => `pd.${c} IS NOT DISTINCT FROM t.${c}`).join(' AND ');

  const sql = `
    WITH per_day AS (
      SELECT
        usage_date::VARCHAR AS date,
        ${dimSelects.join(',\n        ')},
        SUM(cost) AS cost
      FROM ${source}
      WHERE ${whereConditions.join(' AND ')}
      GROUP BY date, ${dimGroupExprs.join(', ')}
    ),
    totals AS (
      SELECT ${dimCols.join(', ')}, SUM(cost) AS total
      FROM per_day
      GROUP BY ${dimCols.join(', ')}
      HAVING SUM(cost) >= ${minLiteral}
    )
    SELECT pd.date AS date, ${dimCols.map((c) => `pd.${c} AS ${c}`).join(', ')}, pd.cost AS cost
    FROM per_day pd
    JOIN totals t ON ${joinOn}
    ORDER BY ${dimCols.join(', ')}, pd.date
  `.trim();

  return { sql, params: qb.build().params };
}

/** Per-column distinct-value counts over the window, plus a row count. Used to
 *  decide which enabled built-in dimensions are stable enough for the default
 *  discovery grain (drops high-cardinality dims like resource_id). */
export function buildDimCardinalityQuery(
  fields: readonly string[],
  dateRange: DateRange,
  opts: QueryContextOptions,
): ParameterizedQuery {
  for (const f of fields) {
    if (!isSafeColumnIdentifier(f)) {
      throw new SecurityError(`Unsafe column "${f}" in cardinality probe.`);
    }
  }
  // Several COUNT(DISTINCT)s: DuckDB keeps the short-description join under
  // them, so the source has the column only when a field or a rule names it.
  const { qb, exclusionClauses, source } = setupQuery({ filters: {}, dateRange }, 'daily', opts, undefined, fields);
  const where = [buildDateRangeWhere(qb, dateRange), ...exclusionClauses];
  const selects = fields.map((f) => `COUNT(DISTINCT ${f}) AS ${f}`);
  selects.push('COUNT(*) AS row_count');
  const sql = `
    SELECT ${selects.join(', ')}
    FROM ${source}
    WHERE ${where.join(' AND ')}
  `.trim();
  return { sql, params: qb.build().params };
}

/** One row per distinct tuple over the discovery grain, with its total cost
 *  over the window. Cheap (no per-day fan-out) — used to enumerate EVERY scope
 *  for discovery, then classify each as worth tracking vs auto-ignore. */
export function buildBaselineTotalsQuery(
  params: { readonly dateRange: DateRange; readonly filters: FilterMap; readonly grainDimensionIds: readonly DimensionId[] },
  opts: QueryContextOptions,
): ParameterizedQuery {
  if (params.grainDimensionIds.length === 0) {
    throw new SecurityError('Baseline discovery requires at least one grain dimension.');
  }
  const { qb, filterClauses, exclusionClauses, source } = setupQuery(
    { filters: params.filters, dateRange: params.dateRange },
    'daily',
    opts,
  );
  const resolved = params.grainDimensionIds.map((id) => resolveField(id, opts.dimensions));
  for (const r of resolved) {
    if (!isSafeColumnIdentifier(r.rawField)) {
      throw new SecurityError(`Unsafe grain column "${r.rawField}" in baseline discovery.`);
    }
  }
  const dimSelects = resolved.map((r) => `${r.fieldExpr} AS ${r.rawField}`);
  // Group on the normalize/alias expressions, not the raw columns (see
  // buildBaselineDiscoveryQuery) so aliased values collapse to one tuple.
  const dimGroupExprs = resolved.map((r) => r.fieldExpr);
  const whereConditions = [
    buildDateRangeWhere(qb, params.dateRange),
    ...filterClauses,
    ...exclusionClauses,
  ];
  const sql = `
    SELECT ${dimSelects.join(', ')}, SUM(cost) AS total
    FROM ${source}
    WHERE ${whereConditions.join(' AND ')}
    GROUP BY ${dimGroupExprs.join(', ')}
  `.trim();
  return { sql, params: qb.build().params };
}

export function buildEntityDetailQuery(
  params: EntityDetailParams,
  opts: QueryContextOptions,
): ParameterizedQuery {
  const granularity = params.granularity ?? 'daily';
  const tier = granularity === 'hourly' ? 'hourly' : 'daily';
  const resolvedTier = effectiveTier(tier, params.dateRange);
  const { qb, filterClauses, exclusionClauses, source } = setupQuery(params, tier, opts);
  const dimResolved = resolveField(params.dimension, opts.dimensions);

  // The entity is a filter on its own value: a display name shared by several
  // accounts ("sre default") matches every underlying id, and '' (the group
  // with no value) every row with none.
  const entityClause = buildSingleFilterClause(dimResolved, [String(params.entity)], opts.accountReverseMap, qb);

  const whereConditions = [
    buildDateRangeWhere(qb, params.dateRange),
    entityClause,
    ...filterClauses,
    ...exclusionClauses,
  ];

  // Group by hour for hourly tier so the entity detail histogram doesn't
  // collapse 24 hourly rows into one date row. Mid-hour fee timestamps are
  // rounded to the nearest hour boundary (see buildDailyCostsQuery comment).
  const groupKey = resolvedTier === 'hourly'
    ? "strftime(date_trunc('hour', usage_hour + INTERVAL '30 minutes'), '%Y-%m-%d %H:00')"
    : `${usageDateBucketExpr(params.granularity)}::VARCHAR`;

  const sql = `
    SELECT
      ${groupKey} AS usage_date,
      service,
      account_id,
      account_name,
      SUM(cost) AS cost
    FROM ${source}
    WHERE ${whereConditions.join(' AND ')}
    GROUP BY ${groupKey}, service, account_id, account_name
    ORDER BY usage_date, cost DESC
  `.trim();

  return { sql, params: qb.build().params };
}

/** Build a DDL statement that materializes the base source into a temp table.
 *  Uses escaped literals instead of parameterized placeholders because DuckDB
 *  does not support prepared DDL. All values originate from app config (cost
 *  scope rules, computed date range), not from user input. */
export function buildMaterializeBaseQuery(
  tier: string,
  dateRange: { readonly start: string; readonly end: string },
  opts: QueryContextOptions,
): string {
  const { dataDir, dimensions, orgAccountsPath, providers, accountReverseMap, costScope } = opts;
  const exclusionClauses = costScope === undefined ? [] : buildExclusionClauses(costScope.rules, dimensions, accountReverseMap);
  const costMetric = costScope?.costMetric ?? DEFAULT_COST_METRIC;
  const branches = resolveProviderBranches(providers, dateRange);
  const source = buildSource({ dataDir, tier, dimensions, orgAccountsPath, providers: branches, costMetric, marketplaceAttribution: costScope?.marketplaceAttribution, includeRawTags: true, slim: true });

  assertDateString(dateRange.start);
  assertDateString(dateRange.end);

  const whereConditions = [
    `usage_date BETWEEN '${dateRange.start}' AND '${dateRange.end}'`,
    ...exclusionClauses,
  ];

  return `CREATE OR REPLACE TABLE cost_base AS SELECT * FROM ${source} WHERE ${whereConditions.join(' AND ')}`;
}

/** Build the DDL that materializes ONE billing period's PRE-AGGREGATED rollup
 *  partition to Parquet. Grain = usage_date + enabled dimension columns (see
 *  `rollupGrainColumns`); measures = SUM(cost) + COUNT(*) AS line_items. The
 *  active cost metric is baked into `cost`, exclusion rows are
 *  dropped at build time, and ALL days are ingested (lagDays stays a query-time
 *  filter). Dimension values are stored RAW — aliasing remains query-time.
 *
 *  The partition holds every row of the period's files, whatever month it is
 *  dated in (`rollupPeriodScope`).
 *
 *  `buildSource` runs over the FULL dimensions (so exclusion rules referencing
 *  a disabled dim such as charge_category still resolve); the GROUP BY is what
 *  collapses non-grain columns away.
 *
 *  Like buildMaterializeBaseQuery this interpolates escaped literals (DuckDB
 *  has no prepared DDL); `period` is validated and `outPath` is app-controlled
 *  and quote-escaped. */
export function buildRollupPartitionQuery(
  period: string,
  tier: string,
  outPath: string,
  opts: QueryContextOptions,
): string {
  const { source, conditions } = rollupPeriodScope(period, tier, opts);
  const groupBy = rollupGrainColumns(opts.dimensions).join(', ');
  const select =
    `SELECT ${groupBy}, CAST(SUM(cost) AS DOUBLE) AS cost, CAST(COUNT(*) AS BIGINT) AS line_items ` +
    `FROM ${source}${whereSql(conditions)} GROUP BY ${groupBy}`;
  return `COPY (${select}) TO ${sqlStringLiteral(outPath)} (FORMAT PARQUET)`;
}

/** What a billing period's rollup build reads: the provider's raw source for
 *  that one period, and the conditions keeping the rows the cost scope keeps.
 *  Shared by the rollup, the resource rollup and the grain probe, so the
 *  three always agree on which line items exist.
 *
 *  Every row of the period's files, whatever its date: the files hold days of
 *  other months too (see period-days.ts), and a row dropped here for its date
 *  would be in no partition at all, since the partition of its own month is
 *  built from that month's files. A reader asks `periodsForRange` which
 *  partitions hold its days, and filters on `usage_date` itself.
 *
 *  `reads` is for a query DuckDB keeps the short-description join under (see
 *  `BuildSourceOptions.shortDescription`): everything the caller writes around
 *  the source besides the conditions. The source then has `short_description`
 *  only when one of them names it. */
function rollupPeriodScope(
  period: string,
  tier: string,
  opts: QueryContextOptions,
  reads?: readonly string[],
): { source: string; conditions: readonly string[] } {
  // Same canonical period check the read_parquet glob applies downstream
  // (buildParquetSource → assertBillingPeriod); kept here to fail fast.
  assertBillingPeriod(period);
  const { dataDir, dimensions, orgAccountsPath, providers, accountReverseMap, costScope } = opts;
  const costMetric = costScope?.costMetric ?? DEFAULT_COST_METRIC;

  // Rollup partitions are built per provider: the caller passes exactly the
  // provider whose store is being (re)built, with the explicit period. Not slim:
  // the grain or an exclusion rule can read Description, and the SELECTs name
  // their columns, so DuckDB prunes the ones nothing reads.
  const conditions = costScope === undefined ? [] : buildExclusionClauses(costScope.rules, dimensions, accountReverseMap);
  const source = buildSource({
    dataDir, tier, dimensions, orgAccountsPath,
    providers: providers.map(pr => ({ name: pr.name, type: pr.type, periods: [period] })),
    costMetric,
    marketplaceAttribution: costScope?.marketplaceAttribution,
    includeRawTags: false,
    shortDescription: reads === undefined ? undefined : namesShortDescription([...reads, ...conditions]),
  });

  return { source, conditions };
}

/** ` WHERE a AND b` for the conditions, or nothing when there are none. */
function whereSql(conditions: readonly string[]): string {
  return conditions.length === 0 ? '' : ` WHERE ${conditions.join(' AND ')}`;
}

const RESOURCE_KEY = RESOURCE_ROLLUP_KEY_COLUMNS.join(', ');

/** Build the DDL that ranks ONE month's (resource, description) pairs by
 *  weight and writes the top `pairs` of them, plus the first one left out, to
 *  Parquet: `resource_id, description, weight, rank` (see resource-rollup.ts).
 *  Ties rank by the pair itself, so the same raw files always give the same
 *  file. The row ranked `pairs + 1`, when there is one, holds the month's tail
 *  bound; without it the month has no pair left out.
 *
 *  Same source, cost metric and exclusions as the rollup partition of that
 *  period (`rollupPeriodScope`): a pair's weight is over every row of the
 *  period's files, so it bounds whatever part of the pair a range reads there.
 *  @throws {SecurityError} when `pairs` is not a positive integer */
export function buildResourceTopQuery(
  period: string,
  tier: string,
  outPath: string,
  opts: QueryContextOptions,
  pairs: number,
): string {
  if (!Number.isSafeInteger(pairs) || pairs < 1) {
    throw new SecurityError(`resource rollup pair count must be a positive integer, got ${String(pairs)}`);
  }
  const { source, conditions } = rollupPeriodScope(period, tier, opts);
  const order = `weight DESC, ${RESOURCE_KEY}`;
  // Top-N first, so only the kept rows are numbered: a window over every
  // pair of the month would sort millions of them.
  const select =
    `SELECT *, row_number() OVER (ORDER BY ${order}) AS rank FROM (` +
    `SELECT ${RESOURCE_KEY}, CAST(SUM(ABS(cost)) AS DOUBLE) AS weight ` +
    `FROM ${source}${whereSql(conditions)} GROUP BY ${RESOURCE_KEY} ` +
    `ORDER BY ${order} LIMIT ${String(pairs + 1)})`;
  return `COPY (${select}) TO ${sqlStringLiteral(outPath)} (FORMAT PARQUET)`;
}

/** Build the DDL that writes ONE month's resource rollup rows to Parquet: the
 *  line items of the pairs listed in `heavyPath` (a Parquet file of
 *  `resource_id, description`), aggregated to the rollup grain plus the pair
 *  (`resourceRollupDimensionColumns`), with the measures an aggregated-table
 *  row returns. A listed pair the month does not have writes nothing. */
export function buildResourceRowsQuery(
  period: string,
  tier: string,
  outPath: string,
  heavyPath: string,
  opts: QueryContextOptions,
): string {
  const { source, conditions } = rollupPeriodScope(period, tier, opts);
  const heavy = `(${RESOURCE_KEY}) IN (SELECT ${RESOURCE_KEY} FROM read_parquet(${sqlStringLiteral(heavyPath)}))`;
  const groupBy = resourceRollupDimensionColumns(opts.dimensions).join(', ');
  const select =
    `SELECT ${groupBy}, CAST(SUM(cost) AS DOUBLE) AS cost, CAST(SUM(list_cost) AS DOUBLE) AS list_cost, ` +
    `CAST(SUM(usage_amount) AS DOUBLE) AS usage_amount, CAST(COUNT(*) AS BIGINT) AS line_items ` +
    `FROM ${source}${whereSql([...conditions, heavy])} ` +
    `GROUP BY ${groupBy}`;
  return `COPY (${select}) TO ${sqlStringLiteral(outPath)} (FORMAT PARQUET)`;
}

/** Build the cardinality probe behind the grain cost/benefit estimator (rollup
 *  design §8). Over ONE recent month it returns, in a single scan:
 *   - `line_items`  — COUNT(*) (the rollup's raw input for that month),
 *   - `grain_rows`  — distinct count of the candidate grain tuple
 *      (the rollup row count for that month), and
 *   - `card_<i>`    — exact distinct count of each enabled dimension's primary
 *      column, so the estimator can flag individual raw-only dims (e.g. resource_id), and
 *   - `loo_<i>`     — the grain row count with that whole dimension removed (a
 *      built-in drops both its id and display column), so the estimator can
 *      attribute marginal rollup size per dimension. Indexed by
 *      `rollupGrainDimensions` order (built-ins first, then tags).
 *
 *  `grain_rows`/`loo_<i>` count distinct 64-bit HASHES of the grain tuple, not
 *  the concatenated strings — exact-to-the-collision (collisions ~0 in practice;
 *  see the body) but with 8-byte keys instead of materializing millions of long
 *  strings. That is a per-key constant-factor cut (~8× peak memory on measured
 *  data), NOT a structural bound: the scan still builds `N+1` distinct sets at
 *  once (full grain + one per enabled dimension), so peak still grows with the
 *  number of enabled dimensions. It moved the live estimate well clear of the
 *  OOM cliff for normal configs; a pathologically wide grain could still be
 *  heavy. NOT HyperLogLog: the per-dimension multiplier is a ratio of two
 *  distinct-counts and approx error compounds across the ratio. A leave-one-out
 *  can only lower the count, so multipliers are ≥ 1 (also clamped in the estimator).
 *
 *  `grainColumns` normally come from `rollupGrainColumns` over the candidate
 *  dimensions (usage_date first) and are projected by `buildSource` — the same
 *  set `buildRollupPartitionQuery` interpolates. They are caller-supplied, so
 *  each entry is identifier-checked before any SQL is assembled. Exclusion rows are dropped so the
 *  counts match what the rollup would actually store. `chr(31)` (unit separator)
 *  joins the tuple so distinct values never collide across columns. */
export function buildGrainProbeQuery(
  period: string,
  grainColumns: readonly string[],
  opts: QueryContextOptions,
): string {
  // The period is checked by rollupPeriodScope, before any SQL is assembled.
  for (const col of grainColumns) assertSafeColumnIdentifier(col, 'grain probe column');
  const { dimensions } = opts;
  const grainDims = rollupGrainDimensions(dimensions);
  // The rows the period's partition is built from, so the counts are the
  // partition's. Several COUNT(DISTINCT)s: DuckDB keeps the short-description
  // join under them, so the source has the column only when the grain, a
  // dimension or a rule names it.
  const { source, conditions } = rollupPeriodScope(period, 'daily', opts, [...grainColumns, ...grainDims.flatMap(d => [d.column, ...d.columns])]);

  // Distinct grain rows. We count distinct 64-bit HASHES of the grain tuple, not
  // the concatenated strings themselves: COUNT(DISTINCT) over a string key
  // materializes the full key (~80+ bytes) for every distinct value in an
  // in-memory hash set that does NOT spill, and the grain is near-unique when a
  // high-cardinality dim (resource_id) is enabled — millions of long keys.
  // Hashing to a UBIGINT keeps the count exact-to-the-collision while storing
  // 8-byte keys, cutting peak probe memory ~8× (measured ~16 GB → ~2 GB on a
  // 7.8M line-item month). COUNT(DISTINCT hash(x)) ≤ COUNT(DISTINCT x): a
  // collision can only merge two tuples, never split one, so the count is a
  // tight lower bound that is monotone with the true grain. Collisions are
  // negligible — a handful per ~7M distinct keys (~1e-6), far below the 6–13%
  // HyperLogLog error that ruled out approx_count_distinct here (that error
  // compounds across the loo ÷ grain ratio, fabricating spurious ×1.1–×1.5
  // impacts for near-redundant dims).
  // 64-bit hash of a grain tuple — the 8-byte distinct key (see above). `cols`
  // are grain columns identifier-checked at the top of this function (and by
  // rollupGrainDimensions for the per-dimension subsets) — no user values.
  const grainHashExpr = (cols: readonly string[]): string => `hash(concat_ws(chr(31), ${cols.join(', ')}))`;
  // Per-dimension cardinality and leave-one-out grain. card_<i> is the
  // dimension's own distinct count (single column — cheap, kept exact); loo_<i>
  // is the grain with that whole dimension removed — a built-in drops both its id
  // and its display column, so a 1:1 display column (account_name ↔ account_id)
  // isn't split into two mutually-covering pseudo-dims. The estimator turns
  // fullGrain ÷ loo_<i> into the marginal rollup size each dimension drives — a
  // correlation-aware impact, computed in this same single scan. loo uses the
  // identical hash trick so all N+1 distinct sets stay 8-byte-keyed.
  const cardSelects = grainDims.map((dim, i) => `CAST(COUNT(DISTINCT ${dim.column}) AS BIGINT) AS card_${String(i)}`);
  const looSelects = grainDims.map((dim, i) => {
    const remove = new Set(dim.columns);
    const cols = grainColumns.filter(g => !remove.has(g));
    return `CAST(COUNT(DISTINCT ${grainHashExpr(cols)}) AS BIGINT) AS loo_${String(i)}`;
  });
  const selects = [
    `CAST(COUNT(*) AS BIGINT) AS line_items`,
    `CAST(COUNT(DISTINCT ${grainHashExpr(grainColumns)}) AS BIGINT) AS grain_rows`,
    ...cardSelects,
    ...looSelects,
  ];
  return `SELECT ${selects.join(', ')} FROM ${source}${whereSql(conditions)}`;
}

/** The UTC days (`day`, `YYYY-MM-DD` text, oldest first) that one billing
 *  period's files of a provider hold rows of: an entry of `PeriodDays`, which
 *  tells `periodsForRange` which periods a date range reads. Every row counts,
 *  in or out of the cost scope: a query with the scope off reads them too.
 *
 *  The day is the one `buildSource` dates a row by. One period of one
 *  provider per query: read together, two providers' timestamp types would be
 *  unified to the first file's.
 *  @throws {SecurityError} when `tier` or `period` is not one */
export function buildPeriodDaysQuery(
  dataDir: string,
  provider: { readonly name: ProviderName; readonly type: ProviderType },
  tier: string,
  period: string,
): string {
  const source = buildParquetSource(dataDir, { name: provider.name, type: provider.type, periods: [period] }, tier);
  return `SELECT DISTINCT CAST(${CHARGE_PERIOD_START_UTC_SQL}::DATE AS VARCHAR) AS day FROM ${source} ` +
    `WHERE ChargePeriodStart IS NOT NULL ORDER BY day`;
}

/** The billing currencies one billing period's files are in: one row per
 *  distinct `BillingCurrency`, upper-cased, in a `currency` column. A scan of
 *  one dictionary-encoded column, like the day list above.
 *
 *  FOCUS makes the column mandatory, but the app's contract
 *  (`REQUIRED_FOCUS_COLUMNS`) never asked for it, so a narrowed export or a
 *  file written before the column existed may lack it: it reads as NULL then,
 *  and the period answers with no row. */
export function buildPeriodCurrenciesQuery(
  dataDir: string,
  provider: { readonly name: ProviderName; readonly type: ProviderType },
  tier: string,
  period: string,
): string {
  const source = withNullableColumns(
    buildParquetSource(dataDir, { name: provider.name, type: provider.type, periods: [period] }, tier),
    [{ name: 'BillingCurrency', type: 'VARCHAR' }],
  );
  return `SELECT DISTINCT upper(trim(CAST(BillingCurrency AS VARCHAR))) AS currency FROM ${source} ` +
    `WHERE BillingCurrency IS NOT NULL ORDER BY currency`;
}

/** The billing currencies of one billing period's rows that carry no usable
 *  exchange rate (`usableUsdRateSql`), in the same shape as
 *  `buildPeriodCurrenciesQuery`: the amounts in them cannot be converted.
 *  Every currency of the period for a provider whose export has no rate
 *  column, or whose files lack it. */
export function buildPeriodRatelessCurrenciesQuery(
  dataDir: string,
  provider: { readonly name: ProviderName; readonly type: ProviderType },
  tier: string,
  period: string,
): string {
  const rateColumn = USD_RATE_COLUMN[provider.type];
  if (rateColumn === null) return buildPeriodCurrenciesQuery(dataDir, provider, tier, period);
  const source = withNullableColumns(
    buildParquetSource(dataDir, { name: provider.name, type: provider.type, periods: [period] }, tier),
    [{ name: 'BillingCurrency', type: 'VARCHAR' }, { name: rateColumn, type: 'DOUBLE' }],
  );
  return `SELECT DISTINCT upper(trim(CAST(BillingCurrency AS VARCHAR))) AS currency FROM ${source} ` +
    `WHERE BillingCurrency IS NOT NULL AND ${usableUsdRateSql(rateColumn, '')} IS NOT TRUE ORDER BY currency`;
}
