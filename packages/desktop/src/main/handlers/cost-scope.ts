import { ipcMain, shell } from 'electron';
import { stringify } from 'yaml';
import {
  DEFAULT_LAG_DAYS,
  freshnessCutoff,
  ConfigValidationError,
  costScopeToYaml,
  dimensionIdSet,
  isRetiredDimensionId,
  validateCostScope,
  buildSource,
  buildRuleMatchExpr,
  logger,
  namesShortDescription,
  providerBranchForRange,
  QueryBuilder,
  tagDimColumn,
  tagSqlColumnsById,
} from '@costgoblin/core';
import type {
  BuildSourceOptions,
  CostScopeConfig,
  CostScopeDailyRow,
  CostScopePreviewResult,
  CostScopePreviewRow,
  CostScopeSampleRow,
  DimensionsConfig,
  ProviderType,
} from '@costgoblin/core';
import type { RawRow } from '../duckdb-client.js';
import type { AppContext } from './context.js';
import { loadOrSeedCostScope } from './cost-scope-load.js';
import { isAbsentForAllProviders } from './dimensions-merge.js';
import { tagSelectItems, tagValuesById, toNum } from './query-utils.js';
import { capPreviewWindow, costScopePreviewWindow } from './query-windows.js';
import { replaceFile } from '../atomic-file.js';

const SAMPLE_ROW_LIMIT = 500;

function toStr(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return '';
}

function mapSampleRow(
  r: RawRow,
  tagSqlColumns: ReadonlyMap<string, string>,
): CostScopeSampleRow {
  return {
    date: toStr(r['usage_date']),
    accountId: toStr(r['account_id']),
    accountName: toStr(r['account_name']),
    region: toStr(r['region']),
    service: toStr(r['service']),
    serviceCategory: toStr(r['service_category']),
    chargeCategory: toStr(r['charge_category']),
    operation: toStr(r['operation']),
    skuMeter: toStr(r['sku_meter']),
    description: toStr(r['description']),
    resourceId: toStr(r['resource_id']),
    usageAmount: toNum(r['usage_amount']),
    cost: toNum(r['cost']),
    listCost: toNum(r['list_cost']),
    excluded: toNum(r['excluded']) === 1,
    tags: tagValuesById(r, tagSqlColumns),
  };
}

function logSettledError(label: string, result: PromiseSettledResult<unknown>): void {
  if (result.status === 'rejected') {
    logger.warn(`cost-scope: ${label} query failed: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
  }
}

// Every rule's dimensionId must resolve to a known built-in or tag dimension.
// Dangling references silently become a bogus column reference in SQL, which
// errors *every* query (exclusion clauses are threaded into all of them), so
// catch it at save time rather than letting the whole app fail at query time.
/** Refuses a rule on a dimension the workspace doesn't know (a typo, a
 *  deleted tag). A dimension no configured provider can fill is known: the
 *  merge drops it from the config (a GCP-only workspace has no Service Code),
 *  yet the built-in AWS Premium Support rule names it and rides along in
 *  every save. Such a rule matches nothing until a provider can fill it. A
 *  retired dimension (the old Provider) is known too, so a rule saved before
 *  it went doesn't block every save: it matches nothing. */
function assertRuleDimensionsExist(
  config: CostScopeConfig,
  dimensions: DimensionsConfig,
  providerTypes: readonly ProviderType[],
): void {
  const knownIds = dimensionIdSet(dimensions);
  for (const rule of config.rules) {
    for (const cond of rule.conditions) {
      const id = String(cond.dimensionId);
      if (!knownIds.has(id) && !isAbsentForAllProviders(id, providerTypes) && !isRetiredDimensionId(id)) {
        throw new ConfigValidationError(
          `Rule '${rule.name}' references unknown dimension '${id}'. Available: ${[...knownIds].join(', ')}`,
        );
      }
    }
  }
}

export function registerCostScopeHandlers(app: AppContext): void {
  const { ctx, getConfig, getCostScope, invalidateCostScope, getQueryDimensions, getAccountReverseMap, getOrgAccountsPath, getQueryProviders, runPreparedQuery } = app;

  ipcMain.handle('cost-scope:get-config', (): Promise<CostScopeConfig> =>
    loadOrSeedCostScope({ costScopePath: ctx.costScopePath, getCostScope }));

  ipcMain.handle('cost-scope:save-config', async (_event, raw: unknown): Promise<void> => {
    const dimensions = await getQueryDimensions();
    const validated = validateCostScope(raw, dimensionIdSet(dimensions));
    // As in the dimensions merge: a costgoblin.yaml that doesn't load
    // exempts nothing.
    const providerTypes = await getConfig()
      .then(c => c.providers.map(p => p.type))
      .catch((): ProviderType[] => []);
    assertRuleDimensionsExist(validated, dimensions, providerTypes);
    await replaceFile(ctx.costScopePath, stringify(costScopeToYaml(validated)), { inPlaceFallback: false });
    invalidateCostScope();
  });

  ipcMain.handle('cost-scope:preview', async (_event, payload: unknown, range: unknown): Promise<CostScopePreviewResult> => {
    const dimensions = await getQueryDimensions();
    // The draft being edited: an enabled rule's condition the user has just
    // added holds no values yet, and the rule previews as it was without it.
    const config = validateCostScope(payload, dimensionIdSet(dimensions), { preview: true });
    const enabledRules = config.rules.filter(r => r.enabled);

    const lagDays = config.lagDays ?? DEFAULT_LAG_DAYS;
    const requested = costScopePreviewWindow(range, ctx.now(), lagDays);
    // A period picked on the preview stops at the draft's freshness lag, as
    // the dashboards will once it is saved.
    const window = capPreviewWindow(requested, freshnessCutoff(ctx.now(), lagDays));
    const { windowDays, startDate: startStr, endDate: endStr } = window ?? requested;

    const zero: CostScopePreviewResult = {
      windowDays,
      startDate: startStr,
      endDate: endStr,
      perRule: enabledRules.map(r => ({ ruleId: r.id, excludedCost: 0, excludedRows: 0 })),
      combined: { excludedCost: 0, excludedRows: 0 },
      unscopedTotalCost: 0,
      scopedTotalCost: 0,
      dailyTotals: [],
      sampleRows: [],
      sampleTotalRowCount: 0,
      tagColumns: [],
    };

    // Empty while onboarding (no provider configured) — same zero-period
    // early return as "no months on disk".
    if (window === null) return zero;
    const branch = providerBranchForRange(await getQueryProviders('daily'), { start: startStr, end: endStr });
    if (branch === null) return zero;

    const orgPath = await getOrgAccountsPath();

    const sourceOptions: BuildSourceOptions = {
      dataDir: ctx.dataDir, tier: 'daily', dimensions, orgAccountsPath: orgPath,
      provider: branch,
      costMetric: config.costMetric,
    };
    const source = buildSource(sourceOptions);

    // Pre-compute each rule's positive match expression once — used to
    // build the `excluded` predicate for the main aggregate query, each
    // per-rule tally, the daily breakdown, and the sample row flag. Rules
    // whose expression is null (all conditions empty) are treated as
    // no-ops and don't appear in the SQL at all.
    // The reverse map resolves account names (what the Account suggestions
    // offer) to ids, as the live queries and rollups do.
    const accountReverseMap = await getAccountReverseMap();
    const ruleExprs: { readonly rule: typeof enabledRules[number]; readonly expr: string | null }[] =
      enabledRules.map(rule => ({ rule, expr: buildRuleMatchExpr(rule, dimensions, accountReverseMap) }));
    const liveExprs = ruleExprs.filter(e => e.expr !== null).map(e => e.expr as string);
    const excludedPredicate = liveExprs.length > 0
      ? liveExprs.map(e => `(${e})`).join(' OR ')
      : 'FALSE';

    // The period comes from the renderer: bound, never interpolated. All three
    // queries share these two parameters and nothing else.
    const qb = new QueryBuilder();
    const inWindow = `usage_date BETWEEN ${qb.addParam(startStr)} AND ${qb.addParam(endStr)}`;
    const { params } = qb.build();

    const tagColumns = dimensions.tags.map(t => ({
      id: tagDimColumn(t),
      label: t.label,
    }));
    // The renderer keys tags by id; the SQL reads each tag's own column.
    const tagSqlColumns = tagSqlColumnsById(dimensions.tags);

    // === Query 1: every aggregate in one scan ===
    // Merges what used to be 5 separate queries (per-rule + combined +
    // unscoped total + scoped total + total row count) into a single pass.
    // DuckDB evaluates each SUM(CASE...) during the same scan, so the cost
    // is roughly one full scan regardless of how many rules are enabled.
    const ruleAggSelects = ruleExprs.map((entry, i) => {
      if (entry.expr === null) return `CAST(0 AS DOUBLE) AS rule_${String(i)}_cost,
          CAST(0 AS DOUBLE) AS rule_${String(i)}_rows`;
      return `CAST(COALESCE(SUM(CASE WHEN (${entry.expr}) THEN cost ELSE 0 END), 0) AS DOUBLE) AS rule_${String(i)}_cost,
          CAST(COALESCE(SUM(CASE WHEN (${entry.expr}) THEN 1 ELSE 0 END), 0) AS DOUBLE) AS rule_${String(i)}_rows`;
    }).join(',\n          ');

    const aggSql = `
      SELECT
        CAST(COALESCE(SUM(cost), 0) AS DOUBLE) AS unscoped_total,
        CAST(COALESCE(SUM(CASE WHEN (${excludedPredicate}) THEN 0 ELSE cost END), 0) AS DOUBLE) AS scoped_total,
        CAST(COALESCE(SUM(CASE WHEN (${excludedPredicate}) THEN cost ELSE 0 END), 0) AS DOUBLE) AS combined_excluded_cost,
        CAST(COALESCE(SUM(CASE WHEN (${excludedPredicate}) THEN 1 ELSE 0 END), 0) AS DOUBLE) AS combined_excluded_rows,
        CAST(COUNT(*) AS DOUBLE) AS total_rows${ruleAggSelects.length > 0 ? `,\n          ${ruleAggSelects}` : ''}
      FROM ${source}
      WHERE ${inWindow}
    `.trim();

    // === Query 2: daily breakdown (separate because GROUP BY) ===
    const dailySql = `
      SELECT
        usage_date::VARCHAR AS date,
        CAST(COALESCE(SUM(CASE WHEN (${excludedPredicate}) THEN 0 ELSE cost END), 0) AS DOUBLE) AS kept_cost,
        CAST(COALESCE(SUM(CASE WHEN (${excludedPredicate}) THEN cost ELSE 0 END), 0) AS DOUBLE) AS excluded_cost
      FROM ${source}
      WHERE ${inWindow}
      GROUP BY usage_date
      ORDER BY usage_date
    `.trim();

    // === Query 3: top-|cost| sample rows (separate because ORDER BY LIMIT) ===
    // CAST numerics to DOUBLE inside the CTE so DECIMAL-typed columns
    // come back as plain numbers — bare source.cost would return a
    // DuckDBDecimalValue object and toNum would yield 0 for every row.
    // Partition-rank the rows so we always return up to SAMPLE_ROW_LIMIT
    // from EACH bucket (kept vs excluded) rather than top-|cost| of the
    // combined set. Otherwise a few very large excluded rows (tax, EDP
    // discount, RI upfront) eat the whole limit and the table looks
    // empty when the user toggles "Hide excluded" on.
    const tagSelects = tagSelectItems(tagSqlColumns);
    const tagSelectSql = tagSelects.length > 0 ? tagSelects.join(',\n          ') : null;
    // A row listing: DuckDB keeps the short-description join under it, where
    // it drops it from under the aggregates above. The sample reads a source
    // without the column unless a rule names it.
    const sampleSource = namesShortDescription([excludedPredicate]) ? source : buildSource({ ...sourceOptions, shortDescription: false });
    const sampleSql = `
      WITH scoped AS (
        SELECT
          usage_date,
          account_id, account_name, region, service, service_category,
          charge_category, operation, sku_meter, description, resource_id,
          CAST(usage_amount AS DOUBLE) AS usage_amount,
          CAST(cost AS DOUBLE) AS cost,
          CAST(list_cost AS DOUBLE) AS list_cost,
          CASE WHEN (${excludedPredicate}) THEN 1 ELSE 0 END AS excluded${tagSelectSql === null ? '' : `,\n          ${tagSelectSql}`}
        FROM ${sampleSource}
        WHERE ${inWindow}
      ),
      ranked AS (
        SELECT *,
          ROW_NUMBER() OVER (PARTITION BY excluded ORDER BY ABS(cost) DESC) AS rn
        FROM scoped
      )
      SELECT
        usage_date::VARCHAR AS usage_date,
        account_id, account_name, region, service, service_category,
        charge_category, operation, sku_meter, description, resource_id,
        usage_amount, cost, list_cost, excluded${tagSelectSql === null ? '' : ',\n        ' + [...tagSqlColumns.values()].join(', ')}
      FROM ranked
      WHERE rn <= ${String(SAMPLE_ROW_LIMIT)}
      ORDER BY excluded ASC, ABS(cost) DESC
    `.trim();

    // Run all three in parallel. The DuckDB worker pool (default size 4)
    // lets independent queries execute concurrently. `allSettled` so one
    // failing query doesn't drop the other two's results.
    const [aggResult, dailyResult, sampleResult] = await Promise.allSettled([
      runPreparedQuery(aggSql, params),
      runPreparedQuery(dailySql, params),
      runPreparedQuery(sampleSql, params),
    ]);

    // Agg → totals + per-rule + combined
    let unscopedTotalCost = 0;
    let scopedTotalCost = 0;
    let sampleTotalRowCount = 0;
    let combined = { excludedCost: 0, excludedRows: 0 };
    const perRule: CostScopePreviewRow[] = ruleExprs.map(e => ({
      ruleId: e.rule.id, excludedCost: 0, excludedRows: 0,
    }));
    if (aggResult.status === 'fulfilled') {
      const row = aggResult.value[0];
      unscopedTotalCost = toNum(row?.['unscoped_total']);
      scopedTotalCost = toNum(row?.['scoped_total']);
      sampleTotalRowCount = toNum(row?.['total_rows']);
      combined = {
        excludedCost: toNum(row?.['combined_excluded_cost']),
        excludedRows: toNum(row?.['combined_excluded_rows']),
      };
      for (let i = 0; i < ruleExprs.length; i++) {
        const entry = ruleExprs[i];
        const prev = perRule[i];
        if (entry === undefined || prev === undefined) continue;
        perRule[i] = {
          ruleId: entry.rule.id,
          excludedCost: toNum(row?.[`rule_${String(i)}_cost`]),
          excludedRows: toNum(row?.[`rule_${String(i)}_rows`]),
        };
      }
    }
    logSettledError('agg', aggResult);

    let dailyTotals: readonly CostScopeDailyRow[] = [];
    if (dailyResult.status === 'fulfilled') {
      dailyTotals = dailyResult.value.map(r => ({
        date: toStr(r['date']),
        keptCost: toNum(r['kept_cost']),
        excludedCost: toNum(r['excluded_cost']),
      }));
    }
    logSettledError('daily', dailyResult);

    let sampleRows: readonly CostScopeSampleRow[] = [];
    if (sampleResult.status === 'fulfilled') {
      sampleRows = sampleResult.value.map(r => mapSampleRow(r, tagSqlColumns));
    }
    logSettledError('sample', sampleResult);

    return {
      windowDays,
      startDate: startStr,
      endDate: endStr,
      perRule,
      combined,
      unscopedTotalCost,
      scopedTotalCost,
      dailyTotals,
      sampleRows,
      sampleTotalRowCount,
      tagColumns,
    };
  });

  ipcMain.handle('cost-scope:reveal-folder', (): void => {
    shell.showItemInFolder(ctx.costScopePath);
  });
}
