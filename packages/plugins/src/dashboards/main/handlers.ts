import { ipcMain, shell } from 'electron';
import { stringify } from 'yaml';
import { dimensionIdSet, SEED_VIEWS_CONFIG, validateViews, viewsConfigToYaml } from '@costgoblin/core';
import type { ViewsConfig } from '@costgoblin/core';
import { loadOrSeedViews } from './views-load.js';
import { replaceFile } from '@costgoblin/desktop/plugin-kit';
import type { AppContext } from '@costgoblin/desktop/plugin-kit';

export function registerViewsHandlers(app: AppContext): void {
  const { ctx, getViews, getQueryDimensions, invalidateViews } = app;

  ipcMain.handle('views:get-config', (): Promise<ViewsConfig> =>
    loadOrSeedViews({ viewsPath: ctx.viewsPath, getViews, invalidateViews }));

  ipcMain.handle('views:save-config', async (_event, raw: unknown): Promise<void> => {
    // Live dimension ids exempt current `tag_user_*`-shaped dimensions from
    // the CUR-era renames — otherwise saving a view grouped by one would
    // silently persist a corrupted id.
    const validated = validateViews(raw, dimensionIdSet(await getQueryDimensions()));
    await replaceFile(ctx.viewsPath, stringify(viewsConfigToYaml(validated)), { inPlaceFallback: false });
    invalidateViews();
  });

  ipcMain.handle('views:reset-defaults', async (): Promise<ViewsConfig> => {
    await replaceFile(ctx.viewsPath, stringify(viewsConfigToYaml(SEED_VIEWS_CONFIG)), { inPlaceFallback: false });
    invalidateViews();
    return SEED_VIEWS_CONFIG;
  });

  ipcMain.handle('views:reveal-folder', (): void => {
    shell.showItemInFolder(ctx.viewsPath);
  });
}
