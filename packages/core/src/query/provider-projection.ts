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
 *  glob is a binder error, not a NULL fill), and with the `extra` columns one
 *  kind of query reads and the ingest contract does not ask for. */
export function withOptionalSourceColumns(
  read: string,
  type: ProviderType,
  extra: readonly NullableColumn[] = [],
): string {
  const columns = sourceDefinition(type).projection.optionalColumns.map((name): NullableColumn => ({ name, type: 'VARCHAR' }));
  return withNullableColumns(read, [...columns, ...extra]);
}

/** The SQL behind the source columns whose raw column differs by provider.
 *  `prefix` qualifies the raw columns ('src.' under the org-accounts join). */
export function providerColumnExprs(type: ProviderType, prefix: string): ProviderColumnExprs {
  return sourceDefinition(type).projection.columnExprs(prefix);
}
