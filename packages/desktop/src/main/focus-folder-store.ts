import { createFocusFolderStore, isQueryCancelled } from '@costgoblin/core';
import type { FocusRowReader, ObjectStoreHandle, ProviderConfig } from '@costgoblin/core';
import type { DuckDBClient } from './duckdb-client.js';
import { isQueryEngineUnavailable } from './query-engine-errors.js';

/** A FOCUS folder is listed by asking each file which billing periods it
 *  holds, and in the main process that question goes to the query engine: its
 *  own process, so a file DuckDB can't survive takes down a query, not the
 *  app. It goes as a build query, out of reach of a view's cancel: a listing
 *  cut short by a click would report the folder's files as unreadable. */
export function focusRowReader(db: Pick<DuckDBClient, 'runBuildQuery'>): FocusRowReader {
  return async (sql, columns) => (await db.runBuildQuery(sql)).map(row => columns.map(column => row[column]));
}

/** A failure that says nothing about the file being read. */
export function isFocusEngineFailure(err: unknown): boolean {
  return isQueryCancelled(err) || isQueryEngineUnavailable(err);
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
  return createFocusFolderStore({
    dataDir,
    providerName: provider.name,
    readRows: focusRowReader(db),
    isEngineFailure: isFocusEngineFailure,
  });
}
