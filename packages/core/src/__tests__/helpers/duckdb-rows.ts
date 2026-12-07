import type { DuckDBConnection, DuckDBPreparedStatement, DuckDBResultReader } from '@duckdb/node-api';

/** A result row keyed by column name. */
export type Row = Record<string, unknown>;

/** Runs `sql` and drains the result into name-keyed rows, each value as DuckDB
 *  hands it over (a DATE is a DuckDBDateValue, a HUGEINT a bigint, …).
 *
 *  A loop rather than `getRowObjects()`: that renames a repeated column name
 *  to `name:1`, where this keeps one key holding the last such column. */
export async function queryAll(conn: DuckDBConnection, sql: string): Promise<Row[]> {
  const result = await conn.run(sql);
  const cols = result.columnCount;
  const names: string[] = [];
  for (let i = 0; i < cols; i++) names.push(result.columnName(i));
  const rows: Row[] = [];
  const chunks = await result.fetchAllChunks();
  for (const chunk of chunks) {
    for (let r = 0; r < chunk.rowCount; r++) {
      const row: Row = {};
      for (let c = 0; c < cols; c++) {
        const name = names[c];
        if (name !== undefined) row[name] = chunk.getColumnVector(c).getItem(r);
      }
      rows.push(row);
    }
  }
  return rows;
}

/** `sql` with each `$n` replaced by its parameter written as a literal, for a
 *  test that runs a builder's `{ sql, params }` through `queryAll`. A string
 *  is quoted as it is, with no escaping: for fixture values only.
 *  `runPrepared` binds the parameters instead, as the app does. */
export function substituteParams(sql: string, params: readonly unknown[]): string {
  let result = sql;
  for (let i = params.length; i >= 1; i--) {
    const param = params[i - 1];
    const value = typeof param === 'string' ? `'${param}'` : String(param);
    result = result.replaceAll('$' + String(i), value);
  }
  return result;
}

/** A VARCHAR literal for a row a test writes with `VALUES`: quotes doubled,
 *  and a typed NULL for null or undefined, which a bare NULL in the first
 *  row would leave DuckDB to guess the column's type from. */
export function sqlText(value: string | null | undefined): string {
  return value === null || value === undefined ? 'CAST(NULL AS VARCHAR)' : `'${value.replaceAll("'", "''")}'`;
}

/** Positional `$1..$n` binding for the parameter types the query builders
 *  emit. Anything else is a test bug, so it throws instead of guessing. */
function bindParams(stmt: DuckDBPreparedStatement, params: readonly unknown[]): void {
  params.forEach((value, i) => {
    if (typeof value === 'string') stmt.bindVarchar(i + 1, value);
    else if (typeof value === 'number' && Number.isInteger(value)) stmt.bindInteger(i + 1, value);
    else if (typeof value === 'number') stmt.bindDouble(i + 1, value);
    else throw new Error(`unexpected query parameter ${String(value)}`);
  });
}

/** Prepares `sql`, binds `params`, and hands the fully read result to `read`
 *  before the statement is destroyed. */
async function readPrepared(
  conn: DuckDBConnection,
  sql: string,
  params: readonly unknown[],
  read: (reader: DuckDBResultReader) => Row[],
): Promise<Row[]> {
  const stmt = await conn.prepare(sql);
  try {
    bindParams(stmt, params);
    return read(await stmt.runAndReadAll());
  } finally {
    stmt.destroySync();
  }
}

/** Runs a builder's `{ sql, params }` and returns the rows as JSON-shaped
 *  values (dates and timestamps as strings, HUGEINT as a string). */
export function runPrepared(conn: DuckDBConnection, sql: string, params: readonly unknown[]): Promise<Row[]> {
  return readPrepared(conn, sql, params, reader => reader.getRowObjectsJson());
}

/** `runPrepared`, with each value as DuckDB hands it over instead of JSON-shaped. */
export function runPreparedValues(conn: DuckDBConnection, sql: string, params: readonly unknown[]): Promise<Row[]> {
  return readPrepared(conn, sql, params, reader => reader.getRowObjects());
}
