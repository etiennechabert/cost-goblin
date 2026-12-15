import { createAppContext, type AppContext, type IpcContext } from './handlers/context.js';
import { registerQueryHandlers } from './handlers/query.js';
import { registerSyncHandlers } from './handlers/sync.js';
import { registerConfigHandlers } from './handlers/config.js';
import { registerSetupHandlers } from './handlers/setup.js';
import { registerDimensionsHandlers } from './handlers/dimensions.js';
import { registerUIHandlers } from './handlers/ui.js';
import { registerOrgHandlers } from './handlers/org.js';
import { registerAutoSyncHandlers } from './handlers/auto-sync.js';
import { registerCostScopeHandlers } from './handlers/cost-scope.js';
import { registerSharingHandlers } from './handlers/sharing.js';
import { registerDataSharingHandlers } from './handlers/data-sharing.js';
import { registerDebugHandlers } from './handlers/debug.js';
import { registerMcpHandlers } from './handlers/mcp-handler.js';
import { registerRollupHandlers } from './handlers/rollup.js';
import { registerQueryEngineHandlers } from './handlers/query-engine.js';
import { registerTelemetryHandlers } from './handlers/telemetry.js';
import { registerSyncLogHandlers } from './handlers/sync-log.js';
import { registerWorkspacesHandlers } from './handlers/workspaces.js';
import { registerPluginsHandlers } from './handlers/plugins.js';
import { registerTagsHandlers } from '@costgoblin/plugins/tags/main';
import { registerTrendHandlers } from '@costgoblin/plugins/trends/main';
import { registerFindingsHandlers } from '@costgoblin/plugins/findings/main';
import { registerBaselinesHandlers } from '@costgoblin/plugins/baselines/main';
import { registerDigestHandlers } from '@costgoblin/plugins/digest/main';
import { registerExplorerHandlers } from '@costgoblin/plugins/explorer/main';
import { registerCommitmentHandlers } from '@costgoblin/plugins/commitments/main';
import { registerViewsHandlers } from '@costgoblin/plugins/dashboards/main';
import { registerForecastHandlers } from '@costgoblin/plugins/forecast/main';
import { registerBudgetsHandlers } from '@costgoblin/plugins/budgets/main';

export type { AppContext, IpcContext } from './handlers/context.js';

/** The handler modules an app registers on `ipcMain`: every channel the
 *  `CostApi` slices map (packages/core/src/api/ and each plugin's `api.ts`
 *  in packages/plugins), and those of the preload's other bridges. The updater's (handlers/update.ts) are registered by
 *  main.ts itself. */
const HANDLER_MODULES: readonly ((app: AppContext) => void)[] = [
  registerQueryHandlers,
  registerSyncHandlers,
  registerConfigHandlers,
  registerSetupHandlers,
  registerDimensionsHandlers,
  registerUIHandlers,
  registerOrgHandlers,
  registerAutoSyncHandlers,
  registerCostScopeHandlers,
  registerSharingHandlers,
  registerDataSharingHandlers,
  registerDebugHandlers,
  registerMcpHandlers,
  registerRollupHandlers,
  registerQueryEngineHandlers,
  registerTelemetryHandlers,
  registerSyncLogHandlers,
  registerWorkspacesHandlers,
  registerPluginsHandlers,
  registerTagsHandlers,
  registerTrendHandlers,
  registerFindingsHandlers,
  registerBaselinesHandlers,
  registerDigestHandlers,
  registerExplorerHandlers,
  registerCommitmentHandlers,
  registerViewsHandlers,
  registerForecastHandlers,
  registerBudgetsHandlers,
];

/** Registers every handler module's channels for `app`. */
export function registerAppHandlers(app: AppContext): void {
  for (const register of HANDLER_MODULES) register(app);
}

export function registerIpcHandlers(ctx: IpcContext): AppContext {
  const app = createAppContext(ctx);
  registerAppHandlers(app);

  app.warmupBase();

  return app;
}
