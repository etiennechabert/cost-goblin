import { ipcMain } from 'electron';
import {
  buildCommitmentCoverage,
  buildCommitmentCoverageQuery,
  buildCommitmentList,
  buildCommitmentListQuery,
  buildCommitmentSeries,
  buildCommitmentSeriesQuery,
  buildCommitmentUsage,
  buildCommitmentUsageQuery,
  capToFreshnessLag,
  commitmentTier,
  emptyCommitmentUsageResult,
  emptyCommitmentsResult,
  logger,
} from '@costgoblin/core';
import type {
  CommitmentCoverageParams,
  CommitmentCoverageResult,
  CommitmentQueryOptions,
  CommitmentTier,
  CommitmentUsageParams,
  CommitmentUsageResult,
  CommitmentsParams,
  CommitmentsResult,
} from '@costgoblin/core';
import type { AppContext } from './context.js';
import { columnForDimension, resolveEntityName } from './query-utils.js';
import { originStore } from '../query-log.js';

/** The Commitments page's queries. They read the raw daily files, and a
 *  series by the hour the hourly ones: the rollup holds neither the contracted
 *  cost nor the commitment a row belongs to. The
 *  cost scope gives the freshness lag and nothing else: its metric and its
 *  exclusion rules say what counts as cost on the cost pages, while a
 *  commitment's figures are sums of two fixed columns over every account that
 *  drew on it. */
export function registerCommitmentHandlers(app: AppContext): void {
  const { ctx, getQueryDimensions: getDimensions, getAccountMap, getAccountReverseMap, getOrgAccountsPath, getQueryCostScope, getQueryProviders, runPreparedQuery } = app;

  async function queryOptions(tier: CommitmentTier = 'daily'): Promise<CommitmentQueryOptions> {
    const [dimensions, orgAccountsPath, providers, accountReverseMap] = await Promise.all([
      getDimensions(), getOrgAccountsPath(), getQueryProviders(tier), getAccountReverseMap(),
    ]);
    return { dataDir: ctx.dataDir, dimensions, orgAccountsPath, providers, accountReverseMap };
  }

  ipcMain.handle('query:commitments', (_event, params: CommitmentsParams): Promise<CommitmentsResult> => originStore.run(params.origin ?? 'commitments', async () => {
    // The series is read from the tier of its bucket. The list is of whole
    // days either way, and the daily files have them at a fraction of the rows.
    const tier = commitmentTier(params.granularity);
    const [opts, seriesOpts, costScope, accountMap] = await Promise.all([
      queryOptions(),
      tier === 'daily' ? null : queryOptions(tier),
      getQueryCostScope(),
      getAccountMap(),
    ]);
    const dateRange = capToFreshnessLag(params.dateRange, ctx.now(), costScope.lagDays);
    if (dateRange === null) return emptyCommitmentsResult(params.dateRange);
    const ranged = { ...params, dateRange };
    const series = buildCommitmentSeriesQuery(ranged, seriesOpts ?? opts);
    const list = buildCommitmentListQuery(ranged, opts);
    if (series === null || list === null) return emptyCommitmentsResult(dateRange);
    logger.info('query:commitments', { granularity: params.granularity ?? 'daily' });
    const [seriesRows, listRows] = await Promise.all([
      runPreparedQuery(series.sql, series.params, false),
      runPreparedQuery(list.sql, list.params, false),
    ]);
    return { dateRange, ...buildCommitmentSeries(seriesRows), ...buildCommitmentList(listRows, accountMap) };
  }));

  ipcMain.handle('query:commitment-coverage', (_event, params: CommitmentCoverageParams): Promise<CommitmentCoverageResult> => originStore.run(params.origin ?? 'commitments:coverage', async () => {
    const [opts, costScope, accountMap] = await Promise.all([queryOptions(), getQueryCostScope(), getAccountMap()]);
    const dateRange = capToFreshnessLag(params.dateRange, ctx.now(), costScope.lagDays);
    if (dateRange === null) return { dateRange: params.dateRange, rows: [], entityCount: 0 };
    const query = buildCommitmentCoverageQuery({ ...params, dateRange }, opts);
    if (query === null) return { dateRange, rows: [], entityCount: 0 };
    logger.info('query:commitment-coverage', { groupBy: params.groupBy, filters: Object.keys(params.filters ?? {}).length });
    const rows = await runPreparedQuery(query.sql, query.params, false);
    // Accounts are grouped by id and shown by name, as on the cost pages.
    const byAccount = columnForDimension(opts.dimensions, params.groupBy) === 'account_id';
    return { dateRange, ...buildCommitmentCoverage(rows, byAccount ? id => resolveEntityName(id, accountMap) : undefined) };
  }));

  // The usage chart under a filter. Its unfiltered figures are part of
  // query:commitments, which reads them in the same pass as the unused cost.
  ipcMain.handle('query:commitment-usage', (_event, params: CommitmentUsageParams): Promise<CommitmentUsageResult> => originStore.run(params.origin ?? 'commitments:usage', async () => {
    const [opts, costScope] = await Promise.all([queryOptions(commitmentTier(params.granularity)), getQueryCostScope()]);
    const dateRange = capToFreshnessLag(params.dateRange, ctx.now(), costScope.lagDays);
    if (dateRange === null) return emptyCommitmentUsageResult(params.dateRange);
    const query = buildCommitmentUsageQuery({ ...params, dateRange }, opts);
    if (query === null) return emptyCommitmentUsageResult(dateRange);
    logger.info('query:commitment-usage', { granularity: params.granularity ?? 'daily', filters: Object.keys(params.filters).length });
    const rows = await runPreparedQuery(query.sql, query.params, false);
    return { dateRange, ...buildCommitmentUsage(rows) };
  }));
}
