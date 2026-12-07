import { ipcMain } from 'electron';
import {
  asDateString,
  asDimensionId,
  buildExclusionClauses,
  buildFilterClauses,
  buildSource,
  capDateRange,
  providerBranchesForRange,
  freshnessCutoff,
  resolveField,
  QueryBuilder,
  toFilterMap,
} from '@costgoblin/core';
import type { AppContext } from './context.js';
import {
  columnForDimension,
  resolveRollupSource,
  toNum,
  toStr,
} from './query-utils.js';
import { originStore } from '../query-log.js';

function mergeAccountRows(
  rows: import('../duckdb-client.js').RawRow[],
  accountMap: Map<string, string>,
): { value: string; label: string; count: number }[] {
  const merged = new Map<string, number>();
  for (const r of rows) {
    const rawVal = toStr(r['val']);
    const name = accountMap.get(rawVal) ?? rawVal;
    merged.set(name, (merged.get(name) ?? 0) + toNum(r['total_cost']));
  }
  return [...merged.entries()]
    .map(([name, cost]) => ({ value: name, label: name, count: cost }))
    .sort((a, b) => b.count - a.count);
}

export function registerFilterHandlers(app: AppContext): void {
  const { ctx, getQueryDimensions: getDimensions, getAccountMap, getAccountReverseMap, getOrgAccountsPath, getQueryCostScope, getQueryProviders, runPreparedQuery, rollupStore } = app;

  ipcMain.handle('query:filter-values', (_event, dimensionId: string, filterEntries: Record<string, readonly string[]>, requestedRange?: { start: string; end: string }, opts?: { bypassCostScope?: boolean }, origin?: string): Promise<{ value: string; label: string; count: number }[]> => originStore.run(origin ?? null, async () => {
    const dimensions = await getDimensions();
    const accountMap = await getAccountMap();
    const accountReverseMap = await getAccountReverseMap();
    const costScope = opts?.bypassCostScope === true
      ? undefined
      : await getQueryCostScope();
    // The freshness lag is part of the cost scope: bypassing the scope (the
    // Cost Scope editor's value pickers) reads the newest days too.
    const cutoff = costScope === undefined ? undefined : freshnessCutoff(ctx.now(), costScope.lagDays);
    const range = requestedRange === undefined || cutoff === undefined
      ? requestedRange
      : capDateRange({ start: asDateString(requestedRange.start), end: asDateString(requestedRange.end) }, cutoff);

    const qb = new QueryBuilder();
    // Throws SecurityError for ids that match neither a built-in nor a tag
    // dimension — a renderer-supplied id must never reach the SQL verbatim.
    const { fieldExpr } = resolveField(asDimensionId(dimensionId), dimensions);
    if (range === null) return [];

    const providers = await getQueryProviders('daily');
    const matSource = range === undefined
      ? undefined
      : resolveRollupSource(rollupStore, providers, range, 'daily', [
          // The other active filters are WHEREd against the same source.
          ...Object.keys(filterEntries).map(k => columnForDimension(dimensions, k)),
          columnForDimension(dimensions, dimensionId), 'cost',
        ]);

    const filterClauses = buildFilterClauses(toFilterMap(filterEntries), dimensions, accountReverseMap, qb);
    // Exclusions are baked into the rollup; only apply them on the raw path.
    const exclusionClauses = matSource === undefined && costScope !== undefined
      ? buildExclusionClauses(costScope.rules, dimensions, accountReverseMap, qb)
      : [];
    const whereClauses = [...filterClauses, ...exclusionClauses];

    // The rollup glob spans all months (NOT pre-windowed like the old in-memory
    // base), so the date filter must be applied on BOTH paths.
    if (range !== undefined) {
      const startParam = qb.addParam(range.start);
      const endParam = qb.addParam(range.end);
      whereClauses.push(`usage_date BETWEEN ${startParam} AND ${endParam}`);
    } else if (cutoff !== undefined) {
      whereClauses.push(`usage_date <= ${qb.addParam(cutoff)}`);
    }

    const whereStr = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    let source: string;
    if (matSource === undefined) {
      // Providers with no data on disk are dropped — their wildcard glob
      // would fail the whole union. No provider with data → empty result.
      const active = providers.filter(p => (p.availablePeriods ?? []).length > 0);
      if (active.length === 0) return [];
      const orgPath = await getOrgAccountsPath();
      // The billing periods holding a day of the range, or every period
      // without one (no `periods`: the tier wildcard). A provider with
      // nothing in the range is left out: its wildcard would read all it has.
      const branches = range === undefined
        ? active.map(p => ({ name: p.name, type: p.type, convertTo: p.convertTo }))
        : providerBranchesForRange(active, range);
      if (branches.length === 0) return [];
      // The scope's metric and marketplace attribution, as the rollup holds
      // them: a value then costs here what a query filtered on it returns
      // (Suggest budgets reads a value's month from this), and a service is
      // listed under the name those queries match. Bypassing the scope
      // reads the amounts as billed.
      source = buildSource({
        dataDir: ctx.dataDir, tier: 'daily', dimensions, orgAccountsPath: orgPath,
        providers: branches,
        costMetric: costScope?.costMetric ?? 'billed',
        marketplaceAttribution: costScope?.marketplaceAttribution,
      });
    } else {
      source = matSource;
    }

    const sql = `
      SELECT ${fieldExpr} AS val, SUM(cost) AS total_cost
      FROM ${source}
      ${whereStr}
      GROUP BY val
      HAVING val IS NOT NULL AND val != ''
      ORDER BY total_cost DESC
      LIMIT 100
    `;

    const params = qb.build().params;
    const rows = await runPreparedQuery(sql, params, matSource !== undefined);
    const isAccountDim = dimensionId === 'account' || dimensionId === 'account_id';
    if (isAccountDim) return mergeAccountRows(rows, accountMap);

    return rows.map(r => {
      const rawVal = toStr(r['val']);
      return { value: rawVal, label: rawVal, count: toNum(r['total_cost']) };
    });
  }));
}
