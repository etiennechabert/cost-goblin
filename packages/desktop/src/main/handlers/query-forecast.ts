import { ipcMain } from 'electron';
import { asDateString, asDimensionId, computeForecast, freshnessCutoff, logger, toFilterMap } from '@costgoblin/core';
import type { ForecastParams, ForecastResult } from '@costgoblin/core';
import { originStore } from '../query-log.js';
import type { AppContext } from './context.js';
import { readDailyCosts } from './query-costs.js';

/** The group-by of the forecast's reads, which only use each day's total.
 *  Service is locked on, so it is always in the rollup grain. */
const TOTALS_GROUP_BY = asDimensionId('service');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A renderer-supplied forecast request, or null when it is not one. The
 *  period's days are checked by core's forecast (anything but YYYY-MM-DD reads
 *  as no data); filter ids reach SQL only through resolveField, values as
 *  query parameters. */
function parseForecastParams(payload: unknown): ForecastParams | null {
  if (!isRecord(payload) || !isRecord(payload['dateRange'])) return null;
  const { start, end } = payload['dateRange'];
  if (typeof start !== 'string' || typeof end !== 'string') return null;
  const filters: Record<string, readonly string[]> = {};
  if (payload['filters'] !== undefined) {
    if (!isRecord(payload['filters'])) return null;
    for (const [id, values] of Object.entries(payload['filters'])) {
      if (!Array.isArray(values) || !values.every((v): v is string => typeof v === 'string')) return null;
      filters[id] = values;
    }
  }
  return {
    dateRange: { start: asDateString(start), end: asDateString(end) },
    filters: toFilterMap(filters),
    origin: typeof payload['origin'] === 'string' ? payload['origin'] : undefined,
  };
}

/** Where a period will end under the given filters, from daily totals read
 *  as the dashboards read them (cost scope, freshness lag, rollup when it can
 *  serve the range). */
async function readForecast(app: AppContext, params: ForecastParams): Promise<ForecastResult> {
  const costScope = await app.getQueryCostScope();
  const cutoff = freshnessCutoff(app.ctx.now(), costScope.lagDays);
  const result = await computeForecast(
    { period: params.dateRange, filters: params.filters, cutoff },
    async (dateRange, filters) => (await readDailyCosts(app, { dateRange, filters, groupBy: TOTALS_GROUP_BY, granularity: 'daily' })).days,
  );
  logger.info('query:forecast', { status: result.forecast.status, asOf: result.asOf });
  return result;
}

/** `query:forecast`: the app's own, outside any plugin, since the burndown
 *  widget reads it on dashboards and on the Budgets page. */
export function registerForecastHandlers(app: AppContext): void {
  ipcMain.handle('query:forecast', (_event, payload: unknown): Promise<ForecastResult> => {
    const params = parseForecastParams(payload);
    if (params === null) return Promise.resolve({ asOf: null, forecast: { status: 'no-data' } });
    return originStore.run(params.origin ?? null, () => readForecast(app, params));
  });
}
