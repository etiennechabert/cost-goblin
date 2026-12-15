// The slices of `CostApi` and the channel maps the preload bridges them
// with: the app's own features in this folder, each plugin's in its `api.ts`
// in `packages/plugins`. Pure data and types: the sandboxed preload bundles
// this entry (`@costgoblin/core/api`), so nothing here may import a value
// from outside this folder, except a plugin's own `api.ts`, which is pure
// data too.
import type { CostApi } from '../types/api.js';
import type { BridgeOnlyChannels, ChannelMap } from './channel-map.js';
import { queryChannels, queryBridgeOnly } from './query.js';
import { forecastChannels } from '@costgoblin/plugins/forecast/api';
import { trendsChannels } from '@costgoblin/plugins/trends/api';
import { tagsChannels } from '@costgoblin/plugins/tags/api';
import { findingsChannels } from '@costgoblin/plugins/findings/api';
import { commitmentsChannels } from '@costgoblin/plugins/commitments/api';
import { budgetsChannels } from '@costgoblin/plugins/budgets/api';
import { explorerChannels } from '@costgoblin/plugins/explorer/api';
import { dashboardsChannels } from '@costgoblin/plugins/dashboards/api';
import { baselinesChannels } from '@costgoblin/plugins/baselines/api';
import { digestChannels, digestBridgeOnly } from '@costgoblin/plugins/digest/api';
import { sharingChannels } from './sharing.js';
import { aiAssistantChannels } from '@costgoblin/plugins/ai-assistant/api';
import { syncChannels, syncBridgeOnly } from './sync.js';
import { setupChannels } from './setup.js';
import { configChannels } from './config.js';
import { orgChannels } from './org.js';
import { dimensionsChannels } from './dimensions.js';
import { costScopeChannels } from './cost-scope.js';
import { preferencesChannels } from './preferences.js';
import { telemetryChannels } from './telemetry.js';
import { workspacesChannels } from './workspaces.js';
import { pluginsChannels } from './plugins.js';

export type { BridgeOnlyChannels, BridgeOnlyEntry, ChannelMap, InvokeEntry } from './channel-map.js';
export { CANCEL_PENDING_QUERIES_CHANNEL, CLEAR_COMPLETED_QUERY_LOG_CHANNEL } from './query.js';
export { SYNC_LOG_APPEND_EVENT } from './sync.js';
export { DIGEST_EVENT } from '@costgoblin/plugins/digest/api';
export type { QueryApi } from './query.js';
export type { ForecastApi } from '@costgoblin/plugins/forecast/api';
export type { TrendsApi } from '@costgoblin/plugins/trends/api';
export type { TagsApi } from '@costgoblin/plugins/tags/api';
export type { FindingsApi } from '@costgoblin/plugins/findings/api';
export type { CommitmentsApi } from '@costgoblin/plugins/commitments/api';
export type { BudgetsApi } from '@costgoblin/plugins/budgets/api';
export type { ExplorerApi } from '@costgoblin/plugins/explorer/api';
export type { DashboardsApi } from '@costgoblin/plugins/dashboards/api';
export type { BaselinesCostApi } from '@costgoblin/plugins/baselines/api';
export type { DigestApi } from '@costgoblin/plugins/digest/api';
export type { SharingApi } from './sharing.js';
export type { AiAssistantApi } from '@costgoblin/plugins/ai-assistant/api';
export type { SyncApi } from './sync.js';
export type { SetupApi } from './setup.js';
export type { ConfigApi } from './config.js';
export type { OrgApi } from './org.js';
export type { DimensionsApi } from './dimensions.js';
export type { CostScopeApi } from './cost-scope.js';
export type { PreferencesApi } from './preferences.js';
export type { TelemetryApi } from './telemetry.js';
export type { WorkspacesApi } from './workspaces.js';
export type { PluginsApi } from './plugins.js';

/** The `CostApi` methods the preload writes by hand. */
export type CostApiBridgeOnly = 'cancelPendingQueries' | 'subscribeSyncLog' | 'subscribeDigest';

/** Every plain `CostApi` method's channel: the preload bridges each one
 *  with `ipcRenderer.invoke`, and a test checks that the main process
 *  handles every channel named here. */
export const COST_API_CHANNELS = {
  ...queryChannels,
  ...forecastChannels,
  ...trendsChannels,
  ...tagsChannels,
  ...findingsChannels,
  ...commitmentsChannels,
  ...budgetsChannels,
  ...explorerChannels,
  ...dashboardsChannels,
  ...baselinesChannels,
  ...digestChannels,
  ...sharingChannels,
  ...aiAssistantChannels,
  ...syncChannels,
  ...setupChannels,
  ...configChannels,
  ...orgChannels,
  ...dimensionsChannels,
  ...costScopeChannels,
  ...preferencesChannels,
  ...telemetryChannels,
  ...workspacesChannels,
  ...pluginsChannels,
} satisfies ChannelMap<CostApi, CostApiBridgeOnly>;

export const COST_API_BRIDGE_ONLY = {
  ...queryBridgeOnly,
  ...digestBridgeOnly,
  ...syncBridgeOnly,
} satisfies BridgeOnlyChannels<CostApi, CostApiBridgeOnly>;
