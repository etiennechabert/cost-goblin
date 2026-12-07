import { createFocusFolderStore, isQueryCancelled } from '@costgoblin/core';
import type { FocusRowReader, ObjectStoreHandle, ProviderConfig } from '@costgoblin/core';
import type { DuckDBClient } from './duckdb-client.js';
import { FOCUS_PROBE_CONCURRENCY } from './duckdb-tuning.js';
import { isQueryEngineUnavailable } from './query-engine-errors.js';

/** A FOCUS folder is listed by asking each file which billing periods it
 *  holds, and in the main process that question goes to the query engine: its
 *  own process, so a file DuckDB can't survive takes down a query, not the
 *  app. It goes as a build query, out of reach of a view's cancel: a listing
 *  cut short by a click would report the folder's files as unreadable. */
function focusRowReader(db: Pick<DuckDBClient, 'runBuildQuery'>): FocusRowReader {
  return async (sql, columns) => (await db.runBuildQuery(sql)).map(row => columns.map(column => row[column]));
}

/** A failure that says nothing about the file being read. */
function isFocusEngineFailure(err: unknown): boolean {
  return isQueryCancelled(err) || isQueryEngineUnavailable(err);
}

/** How the main process asks a folder's files which periods they hold:
 *  through the query engine, a few files at once (`uvThreadpoolSize` counts
 *  them). The wizard's folder check and the inventory both read with it. */
export function focusFolderReadOptions(db: Pick<DuckDBClient, 'runBuildQuery'>): {
  readonly readRows: FocusRowReader;
  readonly isEngineFailure: (err: unknown) => boolean;
  readonly probeConcurrency: number;
} {
  return { readRows: focusRowReader(db), isEngineFailure: isFocusEngineFailure, probeConcurrency: FOCUS_PROBE_CONCURRENCY };
}

/** The store `getDataInventory` lists for `provider`, when it is not one
 *  `createObjectStoreHandle` can open from the provider's auth alone: a
 *  `focus` provider's folder. Undefined for every other type. */
export function providerInventoryStore(
  db: Pick<DuckDBClient, 'runBuildQuery'>,
  dataDir: string,
  provider: ProviderConfig,
): ObjectStoreHandle | undefined {
  if (provider.type !== 'focus') return undefined;
  return createFocusFolderStore({ dataDir, providerName: provider.name, ...focusFolderReadOptions(db) });
}
