import type { ProviderType } from '../types/config.js';

/** How `buildSource` reads each provider's raw files where the providers'
 *  FOCUS exports disagree. The quirks are fixed at read time, once, so every
 *  query path, the rollup and the MCP tools see one value per meaning, and a
 *  mixed workspace groups the two providers' rows together. */

/** Bump a provider's entry when its projection below changes a value a rollup
 *  partition stores. The rollup shape signature records it, so that
 *  provider's rollups rebuild and no other provider's do. 0 adds nothing to
 *  the signature: a provider still at 0 keeps the one it had before revisions
 *  existed. The rules that rewrite a type's description into
 *  `short_description` (short-description.ts) are part of its projection.
 *  gcp 1: region falls back to x_Location; pricing_category takes FOCUS's
 *  casing. */
export const SOURCE_PROJECTION_REVISION: Readonly<Record<ProviderType, number>> = {
  aws: 0,
  gcp: 1,
  focus: 0,
};

/** Whether a provider type's `short_description` is its ChargeDescription
 *  rewritten (short-description.ts) or the description as it is. AWS writes a
 *  sentence per price, region and reservation; Google's is the SKU's name,
 *  with nothing to remove. A folder of FOCUS files is read as it is. */
export function rewritesChargeDescription(type: ProviderType): boolean {
  switch (type) {
    case 'aws': return true;
    case 'gcp': return false;
    // Any vendor's files: the rewrite's rules are read off AWS's sentences,
    // and would cut into a description written another way.
    case 'focus': return false;
  }
}

/** Columns the projection reads that a provider's files may lack. A column
 *  absent from every file of a glob is a binder error, not a NULL fill, and
 *  the GCP canonicalizer guarantees only the FOCUS contract columns:
 *  x_Location reaches the files because it passes every export column
 *  through, so an export without one has none. */
const OPTIONAL_SOURCE_COLUMNS: Readonly<Record<ProviderType, readonly string[]>> = {
  aws: [],
  gcp: ['x_Location'],
  focus: [],
};

/** The column of a provider's export that holds the exchange rate from the
 *  US dollar to the row's billing currency, so that cost / rate is the cost
 *  in dollars; null where the export carries none. Google writes one rate per
 *  invoice month in `currency_conversion_rate`, and bills with it. AWS's
 *  export has no rate: an AWS account billed in another currency cannot be
 *  converted. Keyed on the type union, so a new provider type has to say. */
export const USD_RATE_COLUMN: Readonly<Record<ProviderType, string | null>> = {
  aws: null,
  gcp: 'x_CurrencyConversionRate',
  // FOCUS defines no exchange-rate column, and a folder's files can be any
  // vendor's: its amounts stay as billed.
  focus: null,
};

/** `amount` (a SQL expression in the row's billing currency) in US dollars,
 *  by the rate in `rateColumn`. A row without a usable rate keeps its amount:
 *  Google writes one on every row, and a cost dropped to NULL would be worse
 *  than one left as billed. Usable is a finite number above zero: NULL and 0
 *  divide to nothing, a negative rate turns a cost into a credit, and NaN
 *  makes a NaN of every sum the row is in (DuckDB orders NaN above every
 *  number, so `> 0` alone lets it through). The rate is cast because a file
 *  may hold it as text, and reads NULL where no file of the read has the
 *  column (`withNullableColumns`). */
export function usdAmountExpr(amount: string, rateColumn: string, prefix: string): string {
  const rate = `TRY_CAST(${prefix}${rateColumn} AS DOUBLE)`;
  return `(${amount}) / CASE WHEN ${usableUsdRateSql(rateColumn, prefix)} THEN ${rate} ELSE 1 END`;
}

/** True on a row whose `rateColumn` holds a rate `usdAmountExpr` divides by:
 *  NULL (not true) on one without. The same test decides, before any query,
 *  whether a provider's files can be converted at all
 *  (`buildPeriodRatelessCurrenciesQuery`). */
export function usableUsdRateSql(rateColumn: string, prefix: string): string {
  const rate = `TRY_CAST(${prefix}${rateColumn} AS DOUBLE)`;
  return `(${rate} > 0 AND isfinite(${rate}))`;
}

/** A column a read may lack, and the SQL type it reads as when it does. */
export interface NullableColumn {
  readonly name: string;
  readonly type: 'VARCHAR' | 'DOUBLE' | 'BOOLEAN' | 'TIMESTAMP';
}

/** `read` (a `read_parquet(...)` call) widened with `columns`: a union BY
 *  NAME with an empty row that has them, so a file without one reads a NULL
 *  of its type. DuckDB prunes the unused columns through the union as it
 *  does for the bare read. `columns` are trusted identifiers, never config. */
export function withNullableColumns(read: string, columns: readonly NullableColumn[]): string {
  if (columns.length === 0) return read;
  const nulls = columns.map(c => `CAST(NULL AS ${c.type}) AS ${c.name}`).join(', ');
  return `(SELECT * FROM ${read} UNION ALL BY NAME SELECT ${nulls} WHERE FALSE)`;
}

/** `read` widened with the provider's optional columns, with `rateColumn`
 *  when the read converts its amounts, and with the `extra` columns one kind
 *  of query reads and the ingest contract does not ask for. */
export function withOptionalSourceColumns(
  read: string,
  type: ProviderType,
  rateColumn: string | null = null,
  extra: readonly NullableColumn[] = [],
): string {
  const columns = OPTIONAL_SOURCE_COLUMNS[type].map((name): NullableColumn => ({ name, type: 'VARCHAR' }));
  const rate: readonly NullableColumn[] = rateColumn === null ? [] : [{ name: rateColumn, type: 'DOUBLE' }];
  return withNullableColumns(read, [...columns, ...rate, ...extra]);
}

/** FOCUS's PricingCategory values, in the spec's casing. */
const FOCUS_PRICING_CATEGORIES: readonly string[] = ['Standard', 'Dynamic', 'Committed', 'Other'];

/** PricingCategory read case-insensitively and written in FOCUS's casing.
 *  Google's export writes 'standard' where its documentation and the spec say
 *  'Standard', which AWS writes: one category would show as two values. A
 *  value FOCUS doesn't define passes through. */
function specCasedPricingCategory(prefix: string): string {
  const arms = FOCUS_PRICING_CATEGORIES.map(v => `WHEN '${v.toLowerCase()}' THEN '${v}'`).join(' ');
  return `CASE lower(${prefix}PricingCategory) ${arms} ELSE COALESCE(${prefix}PricingCategory, '') END`;
}

/** The SQL behind the source columns whose raw column differs by provider.
 *  `prefix` qualifies the raw columns ('src.' under the org-accounts join). */
export interface ProviderColumnExprs {
  readonly region: string;
  readonly pricingCategory: string;
}

export function providerColumnExprs(type: ProviderType, prefix: string): ProviderColumnExprs {
  switch (type) {
    case 'aws':
      return {
        region: `COALESCE(${prefix}RegionId, '')`,
        pricingCategory: `COALESCE(${prefix}PricingCategory, '')`,
      };
    case 'gcp':
      return {
        // Google leaves RegionId empty on multi-region and global charges
        // (BigQuery's US multi-region, Vertex AI's global endpoint) and names
        // the location in x_Location: 'us', 'europe', 'global'. Marketplace
        // rows have neither and stay ''.
        region: `COALESCE(NULLIF(${prefix}RegionId, ''), ${prefix}x_Location, '')`,
        pricingCategory: specCasedPricingCategory(prefix),
      };
    case 'focus':
      return {
        region: `COALESCE(${prefix}RegionId, '')`,
        // Any vendor's files: none is known to write FOCUS's casing, and
        // reading it case-insensitively costs a vendor that does nothing.
        pricingCategory: specCasedPricingCategory(prefix),
      };
  }
}
