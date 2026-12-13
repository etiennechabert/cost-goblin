import type { ProviderType } from '../types/config.js';
import type { ProviderColumnExprs } from '../sources/definition.js';
import { mapSources, sourceDefinition } from '../sources/registry.js';

export type { ProviderColumnExprs } from '../sources/definition.js';

/** How `buildSource` reads each provider's raw files where the providers'
 *  FOCUS exports disagree. The quirks are fixed at read time, once, so every
 *  query path, the rollup and the MCP tools see one value per meaning, and a
 *  mixed workspace groups the two providers' rows together.
 *
 *  Each type's reading is declared with the rest of what is particular to
 *  it, in its source definition (`sources/<type>/index.ts`, `projection`).
 *  The tables below are lookups into those. */

/** Bump a provider's `projection.revision` when its projection changes a
 *  value a rollup partition stores. The rollup shape signature records it,
 *  so that provider's rollups rebuild and no other provider's do. 0 adds
 *  nothing to the signature: a provider still at 0 keeps the one it had
 *  before revisions existed. The rules that rewrite a type's description into
 *  `short_description` (short-description.ts) are part of its projection. */
export const SOURCE_PROJECTION_REVISION: Readonly<Record<ProviderType, number>> = mapSources(s => s.projection.revision);

/** Whether a provider type's `short_description` is its ChargeDescription
 *  rewritten (short-description.ts) or the description as it is. */
export function rewritesChargeDescription(type: ProviderType): boolean {
  return sourceDefinition(type).projection.rewritesChargeDescription;
}

/** The column of a provider's export that holds the exchange rate from the
 *  US dollar to the row's billing currency, so that cost / rate is the cost
 *  in dollars; null where the export carries none. */
export const USD_RATE_COLUMN: Readonly<Record<ProviderType, string | null>> = mapSources(s => s.projection.usdRateColumn);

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

/** `read` widened with the provider's optional columns (columns the
 *  projection reads that its files may lack: one absent from every file of a
 *  glob is a binder error, not a NULL fill), with `rateColumn`
 *  when the read converts its amounts, and with the `extra` columns one kind
 *  of query reads and the ingest contract does not ask for. */
export function withOptionalSourceColumns(
  read: string,
  type: ProviderType,
  rateColumn: string | null = null,
  extra: readonly NullableColumn[] = [],
): string {
  const columns = sourceDefinition(type).projection.optionalColumns.map((name): NullableColumn => ({ name, type: 'VARCHAR' }));
  const rate: readonly NullableColumn[] = rateColumn === null ? [] : [{ name: rateColumn, type: 'DOUBLE' }];
  return withNullableColumns(read, [...columns, ...rate, ...extra]);
}

/** The SQL behind the source columns whose raw column differs by provider.
 *  `prefix` qualifies the raw columns ('src.' under the org-accounts join). */
export function providerColumnExprs(type: ProviderType, prefix: string): ProviderColumnExprs {
  return sourceDefinition(type).projection.columnExprs(prefix);
}
