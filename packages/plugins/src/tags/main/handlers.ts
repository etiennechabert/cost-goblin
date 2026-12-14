import { ipcMain } from 'electron';
import { asDollars, capToFreshnessLag, logger } from '@costgoblin/core';
import type { QueryContextOptions } from '@costgoblin/core';
import { originStore, providersEmptyForRange, resolveEntityName } from '@costgoblin/desktop/plugin-kit';
import type { AppContext } from '@costgoblin/desktop/plugin-kit';
import type { MissingTagsParams, MissingTagsResult } from '../api.js';
import { buildMissingTagsQuery, buildMissingTagsResult, buildNonResourceCostQuery } from '../core/index.js';

/** The Tags plugin's IPC handler: `query:missing-tags`. */
export function registerTagsHandlers(app: AppContext): void {
  const { ctx, getQueryDimensions: getDimensions, getAccountMap, getAccountReverseMap, getOrgAccountsPath, getQueryCostScope, getQueryProviders, runPreparedQuery } = app;

  ipcMain.handle('query:missing-tags', (_event, params: MissingTagsParams): Promise<MissingTagsResult> => originStore.run(params.origin ?? null, async () => {
    const dimensions = await getDimensions();
    const accountMap = await getAccountMap();
    const accountReverseMap = await getAccountReverseMap();
    const orgPath = await getOrgAccountsPath();
    const costScope = await getQueryCostScope();
    logger.info('query:missing-tags', { tagDimension: params.tagDimension });

    const providers = await getQueryProviders('daily');
    const dateRange = capToFreshnessLag(params.dateRange, ctx.now(), costScope.lagDays);
    if (dateRange === null || providersEmptyForRange(providers, dateRange)) {
      return {
        rows: [],
        totalRows: 0,
        totalActionableCost: asDollars(0),
        totalLikelyUntaggableCost: asDollars(0),
        totalNonResourceCost: asDollars(0),
        actionableCount: 0,
        likelyUntaggableCount: 0,
        unfilteredActionableCount: 0,
        unfilteredActionableCost: asDollars(0),
        unfilteredLikelyUntaggableCount: 0,
        unfilteredLikelyUntaggableCost: asDollars(0),
        nonResourceRows: [],
      };
    }
    // missing-tags / non-resource-cost reference resource_id, line_item_type and
    // raw tags — none in the rollup grain — so they always query raw.
    const qcOpts: QueryContextOptions = { dataDir: ctx.dataDir, dimensions, orgAccountsPath: orgPath, providers, accountReverseMap, costScope, materializedSource: undefined };
    const resourceQuery = buildMissingTagsQuery({ ...params, dateRange }, qcOpts);
    const nonResourceQuery = buildNonResourceCostQuery({ ...params, dateRange }, qcOpts);
    const [resourceRows, nonResourceRows] = await Promise.all([
      runPreparedQuery(resourceQuery.sql, resourceQuery.params, false),
      runPreparedQuery(nonResourceQuery.sql, nonResourceQuery.params, false),
    ]);
    const result = buildMissingTagsResult(resourceRows, nonResourceRows, Number(params.minCost));
    return {
      ...result,
      rows: result.rows.map(r => ({
        ...r,
        accountName: resolveEntityName(r.accountId, accountMap) || r.accountName,
      })),
    };
  }));
}
