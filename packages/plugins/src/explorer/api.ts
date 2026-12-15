// The Explorer plugin's contract with the renderer. Pure data and types: the
// sandboxed preload bundles this file through `@costgoblin/core/api`.
import type {
  AggregatedGroupCountParams,
  AggregatedTableParams,
  AggregatedTableResult,
  ExplorerFilterValue,
  ExplorerFilterValuesParams,
  ExplorerOverviewParams,
  ExplorerOverviewResult,
  ExplorerPreferences,
  ExplorerPreferencesUpdate,
  ExplorerRowsParams,
  ExplorerRowsResult,
} from '@costgoblin/core';
import type { ChannelMap } from '@costgoblin/core/api';

/** The explorer plugin: line items, aggregated tables and the page's
 *  preferences. */
export interface ExplorerApi {
  /** Daily histogram + aggregate totals for the Explorer. Independent of
   *  sort so the histogram doesn't re-fetch when the user reorders a
   *  column. */
  queryExplorerOverview(params: ExplorerOverviewParams): Promise<ExplorerOverviewResult>;
  /** Top-|cost| sample rows under the explorer's filters + sort. Only
   *  fires when sort / filters / range / scope changes — the overview
   *  query handles the histogram independently. */
  queryExplorerRows(params: ExplorerRowsParams): Promise<ExplorerRowsResult>;
  queryAggregatedTable(params: AggregatedTableParams): Promise<AggregatedTableResult>;
  /** How many groups an aggregated table has: the `totalRows` a
   *  `queryAggregatedTable` asked with `deferTotalRows` left out. */
  countAggregatedGroups(params: AggregatedGroupCountParams): Promise<number>;
  /** Facet values for a single dim under the explorer's other filters.
   *  Rolls the current dim out of the filter set so the dropdown shows
   *  every value remaining under the other filters. */
  getExplorerFilterValues(params: ExplorerFilterValuesParams): Promise<ExplorerFilterValue[]>;
  getExplorerPreferences(): Promise<ExplorerPreferences>;
  /** Persist a partial preferences update. Omitted fields are preserved on
   *  disk — send only the fields being changed. See
   *  `ExplorerPreferencesUpdate` for why that matters. */
  saveExplorerPreferences(prefs: ExplorerPreferencesUpdate): Promise<void>;
}

export const explorerChannels = {
  queryExplorerOverview: { channel: 'explorer:query-overview', args: 1 },
  queryExplorerRows: { channel: 'explorer:query-rows', args: 1 },
  queryAggregatedTable: { channel: 'explorer:query-aggregated-table', args: 1 },
  countAggregatedGroups: { channel: 'explorer:count-aggregated-groups', args: 1 },
  getExplorerFilterValues: { channel: 'explorer:filter-values', args: 1 },
  getExplorerPreferences: { channel: 'explorer:get-preferences', args: 0 },
  saveExplorerPreferences: { channel: 'explorer:save-preferences', args: 1 },
} satisfies ChannelMap<ExplorerApi>;
