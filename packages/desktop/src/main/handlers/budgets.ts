import { ipcMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { stringify } from 'yaml';
import {
  asDimensionId,
  budgetsConfigToYaml,
  computeBudgetStatuses,
  ConfigValidationError,
  dimensionIdSet,
  freshnessCutoff,
  loadBudgets,
  logger,
  validateBudgets,
} from '@costgoblin/core';
import type { BudgetsConfig, BudgetStatusResult } from '@costgoblin/core';
import type { AppContext, IpcContext } from './context.js';
import { readDailyCosts } from './query-costs.js';
import { originStore } from '../query-log.js';

/** The group-by of the budget reads, which only use each day's total.
 *  Service is locked on, so it is always in the rollup grain. */
const TOTALS_GROUP_BY = asDimensionId('service');

/** budgets.yaml sits with the workspace's other config files. */
export function budgetsPath(ctx: Pick<IpcContext, 'configPath'>): string {
  return join(dirname(ctx.configPath), 'budgets.yaml');
}

/** Current dimension ids keep a live `tag_user_*`-shaped dimension from the
 *  CUR-era renames. Without a dimensions config that loads, ids are read as
 *  written before the renames existed. */
async function liveDimensionIds(app: AppContext): Promise<ReadonlySet<string> | undefined> {
  return app.getDimensions().then(dimensionIdSet, () => undefined);
}

/** The workspace's budgets: none while budgets.yaml doesn't exist; rejects
 *  when it exists but doesn't load. Read from disk each time: the file is a
 *  few lines, and an edit by hand shows on the next read. */
export async function readBudgets(app: AppContext): Promise<BudgetsConfig> {
  return loadBudgets(budgetsPath(app.ctx), await liveDimensionIds(app));
}

/** Where each budget stands in `month`, from daily totals read as the
 *  dashboards read them (cost scope, freshness lag, rollup when it can serve
 *  the range). */
export async function readBudgetStatuses(app: AppContext, month: string): Promise<BudgetStatusResult> {
  const { budgets } = await readBudgets(app);
  const costScope = await app.getQueryCostScope();
  const cutoff = freshnessCutoff(app.ctx.now(), costScope.lagDays);
  const result = await computeBudgetStatuses(
    { budgets, month, cutoff },
    async (dateRange, filters) => (await readDailyCosts(app, { dateRange, filters, groupBy: TOTALS_GROUP_BY, granularity: 'daily' })).days,
  );
  logger.info('budgets:status', { month, budgets: budgets.length });
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function registerBudgetsHandlers(app: AppContext): void {
  const { ctx, getQueryDimensions } = app;

  ipcMain.handle('budgets:get', (): Promise<BudgetsConfig> => readBudgets(app));

  ipcMain.handle('budgets:save', async (_event, raw: unknown): Promise<void> => {
    const known = dimensionIdSet(await getQueryDimensions());
    const validated = validateBudgets(raw, known);
    // A budgets.yaml that exists but doesn't load is the user's to repair:
    // this rejects on it rather than write over it.
    const stored = await loadBudgets(budgetsPath(ctx), known);
    // A filter on a dimension the workspace doesn't have would fail the
    // budget's every read, so a save adds none. One the stored budget
    // already has is let through: its dimension was removed after the
    // budget was saved (the Budgets page says so on its card), and refusing
    // it here would refuse every save of the list, the one that fixes or
    // deletes another budget included.
    const storedFilters = new Map(stored.budgets.map(b => [b.id, new Set(Object.keys(b.filters))]));
    for (const budget of validated.budgets) {
      for (const id of Object.keys(budget.filters)) {
        if (!known.has(id) && storedFilters.get(budget.id)?.has(id) !== true) {
          throw new ConfigValidationError(`Budget '${budget.name}' filters on unknown dimension '${id}'. Available: ${[...known].join(', ')}`);
        }
      }
    }
    // Written beside the file and renamed over it, so a crash mid-write
    // leaves the budgets as they were.
    const path = budgetsPath(ctx);
    const tmpPath = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmpPath, stringify(budgetsConfigToYaml(validated)));
      await rename(tmpPath, path);
    } catch (err: unknown) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  });

  ipcMain.handle('budgets:status', (_event, payload: unknown): Promise<BudgetStatusResult> => {
    if (!isRecord(payload) || typeof payload['month'] !== 'string') {
      return Promise.reject(new RangeError('budgets:status needs a month (YYYY-MM)'));
    }
    const { month } = payload;
    const origin = typeof payload['origin'] === 'string' ? payload['origin'] : null;
    return originStore.run(origin, () => readBudgetStatuses(app, month));
  });
}
