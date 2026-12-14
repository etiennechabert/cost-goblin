import { ipcMain } from 'electron';
import {
  countSavings,
  loadSavingsRecommendations,
  SeveralSourcesError,
  workspaceSource,
} from '@costgoblin/core';
import type { SavingsResult } from '@costgoblin/core';
import { originStore } from '@costgoblin/desktop/plugin-kit';
import type { AppContext } from '@costgoblin/desktop/plugin-kit';

/** `query:savings`: the latest Cost Optimization Hub snapshot's
 *  recommendations. */
export function registerSavingsQueryHandlers(app: AppContext): void {
  const { ctx, getAccountMap, getConfig, runQuery } = app;

  ipcMain.handle('query:savings', (): Promise<SavingsResult> => originStore.run('savings', async () => {
    const [config, accountMap] = await Promise.all([getConfig(), getAccountMap()]);
    // Reads the snapshots, not the billing files getQueryProviders lists, so
    // it refuses a workspace that lists several sources itself.
    const source = workspaceSource(config.providers);
    if (source.kind === 'several') throw new SeveralSourcesError(source.names);
    // Each provider's latest Cost Optimization Hub snapshot only: an older
    // day still lists what has since been implemented or superseded.
    const { recommendations, snapshots, unreadSnapshots, currency } = await loadSavingsRecommendations(ctx.dataDir, config.providers, runQuery, accountMap);
    return { recommendations, snapshots, unreadSnapshots, currency, totalMonthlySavings: countSavings(recommendations).totalMonthlySavings };
  }));
}
