// The Dashboards plugin's contract with the renderer. Pure data and types:
// the sandboxed preload bundles this file through `@costgoblin/core/api`.
import type { ViewsConfig } from '@costgoblin/core';
import type { ChannelMap } from '@costgoblin/core/api';

/** The dashboards plugin: views.yaml. */
export interface DashboardsApi {
  /** User-defined dashboard views. Read-modify-write through `saveViewsConfig`.
   *  `resetViewsConfig` overwrites the file with the seed (Cost Overview) view.
   *  `getViewsConfig` writes the seed views only when views.yaml doesn't
   *  exist; one that fails to parse or validate is left as it is and the call
   *  rejects with why. */
  getViewsConfig(): Promise<ViewsConfig>;
  saveViewsConfig(config: ViewsConfig): Promise<void>;
  resetViewsConfig(): Promise<ViewsConfig>;
  /** Reveal `views.yaml` in the OS file manager (Finder / Explorer). */
  revealViewsFolder(): Promise<void>;
}

export const dashboardsChannels = {
  getViewsConfig: { channel: 'views:get-config', args: 0 },
  saveViewsConfig: { channel: 'views:save-config', args: 1 },
  resetViewsConfig: { channel: 'views:reset-defaults', args: 0 },
  revealViewsFolder: { channel: 'views:reveal-folder', args: 0 },
} satisfies ChannelMap<DashboardsApi>;
