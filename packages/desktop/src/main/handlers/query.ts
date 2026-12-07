import { ipcMain } from 'electron';
import { workspaceCurrencyOf, type WorkspaceCurrency } from '@costgoblin/core';
import type { AppContext } from './context.js';
import { registerCostHandlers } from './query-costs.js';
import { registerForecastHandlers } from './query-forecast.js';
import { registerTrendHandlers } from './query-trends.js';
import { registerRecommendationHandlers } from './query-recommendations.js';
import { registerFilterHandlers } from './query-filters.js';
import { registerCommitmentHandlers } from './query-commitments.js';

export function registerQueryHandlers(app: AppContext): void {
  ipcMain.handle('query:cancel-pending', () => {
    app.ctx.db.cancelPendingQueries();
  });
  ipcMain.handle('costs:await-base', (_event, timeoutMs: unknown): Promise<boolean> => {
    const ms = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 90_000;
    return app.awaitWarmup(ms);
  });
  // What every amount the app shows is in: the currency the synced daily
  // files bill in, or the one the queries convert them to. Both come from
  // the same specs, so the sign and the amounts under it agree.
  ipcMain.handle('query:workspace-currency', async (): Promise<WorkspaceCurrency> =>
    workspaceCurrencyOf(await app.getQueryProviders('daily')));
  ipcMain.handle('cache:clear-all', async () => {
    await app.clearAllCaches();
  });
  registerCostHandlers(app);
  registerForecastHandlers(app);
  registerTrendHandlers(app);
  registerRecommendationHandlers(app);
  registerFilterHandlers(app);
  registerCommitmentHandlers(app);
}
