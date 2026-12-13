import type { PerformanceInfo, PerformanceSettings } from '../types/api.js';
import type { WorkspaceCurrency } from '../types/currency.js';
import type {
  CostQueryParams,
  CostResult,
  DailyCostsParams,
  DailyCostsResult,
  EntityDetailParams,
  EntityDetailResult,
} from '../types/query.js';
import type { BridgeOnlyChannels, ChannelMap } from './channel-map.js';

/** The cost queries every view and widget runs, the workspace currency, and
 *  the query engine's caches and tuning. */
export interface QueryApi {
  queryCosts(params: CostQueryParams): Promise<CostResult>;
  queryDailyCosts(params: DailyCostsParams): Promise<DailyCostsResult>;
  queryEntityDetail(params: EntityDetailParams): Promise<EntityDetailResult>;
  getFilterValues(dimensionId: string, filters: Record<string, readonly string[]>, dateRange?: { start: string; end: string }, opts?: { bypassCostScope?: boolean }, origin?: string): Promise<{ value: string; label: string; count: number }[]>;
  /** The currency the workspace's amounts are in: the `BillingCurrency` of
   *  the synced daily files; when they hold more than one, US dollars where
   *  every other amount can be converted (`converted`), and `mixed` where
   *  not. The queries convert the same providers, so this is what every cost
   *  the app shows is in. */
  getWorkspaceCurrency(): Promise<WorkspaceCurrency>;
  /** Cancel all queued (not yet running) DuckDB queries. Call on view
   *  navigation so stale queries from the previous view don't hold pool
   *  connections and slow down the new view's queries. */
  cancelPendingQueries(): Promise<void>;
  /** Wipe every backend cache (LRU result cache, column probe cache,
   *  in-flight de-dup map, materialized base table, plus the in-memory
   *  config/dimensions/views snapshots). The base table is re-warmed in
   *  the background. The renderer should follow up with its own view
   *  refresh so the user sees fresh data. */
  clearAllCaches(): Promise<void>;
  /** Machine-derived DuckDB tuning defaults + ranges + the user's current
   *  overrides, for the performance settings UI. */
  getPerformanceInfo(): Promise<PerformanceInfo>;
  /** Persist DuckDB tuning overrides (null = auto) and apply them live. */
  setPerformanceSettings(perf: PerformanceSettings): Promise<void>;
  /** Resolve once the in-memory cost_base materialized table is ready (`true`)
   *  or the wait times out / no base is being built (`false`). The renderer
   *  awaits this before the startup dimension prewarm so those probes — and the
   *  first dashboard queries that follow — hit the in-memory base instead of
   *  racing the materialize with concurrent full raw-parquet scans. */
  awaitMaterializedBase(timeoutMs: number): Promise<boolean>;
}

export const queryChannels = {
  queryCosts: { channel: 'query:costs', args: 1 },
  queryDailyCosts: { channel: 'query:daily-costs', args: 1 },
  queryEntityDetail: { channel: 'query:entity-detail', args: 1 },
  getFilterValues: { channel: 'query:filter-values', args: 5 },
  getWorkspaceCurrency: { channel: 'query:workspace-currency', args: 0 },
  clearAllCaches: { channel: 'cache:clear-all', args: 0 },
  getPerformanceInfo: { channel: 'perf:get-info', args: 0 },
  setPerformanceSettings: { channel: 'perf:set', args: 1 },
  awaitMaterializedBase: { channel: 'costs:await-base', args: 1 },
} satisfies ChannelMap<QueryApi, 'cancelPendingQueries'>;

export const CANCEL_PENDING_QUERIES_CHANNEL = 'query:cancel-pending';
export const CLEAR_COMPLETED_QUERY_LOG_CHANNEL = 'debug:clear-completed';

/** Cancelling also clears the finished entries of the debug query log, and
 *  leaves the in-flight count the debug overlay shows alone. */
export const queryBridgeOnly = {
  cancelPendingQueries: { invokes: [CANCEL_PENDING_QUERIES_CHANNEL, CLEAR_COMPLETED_QUERY_LOG_CHANNEL], events: [] },
} satisfies BridgeOnlyChannels<QueryApi, 'cancelPendingQueries'>;
