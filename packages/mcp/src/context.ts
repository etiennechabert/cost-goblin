import type {
  BudgetsConfig,
  Clock,
  CostGoblinConfig,
  CostScopeConfig,
  DimensionsConfig,
  PluginStatuses,
  ProviderSourceSpec,
} from '@costgoblin/core';

export type RawRow = Readonly<Record<string, unknown>>;

export interface McpContext {
  readonly dataDir: string;
  /** Root for per-workspace state JSONs (baselines, org lookups). */
  readonly stateDir: string;
  readonly runQuery: (sql: string) => Promise<RawRow[]>;
  readonly runPreparedQuery: (sql: string, params: readonly unknown[]) => Promise<RawRow[]>;
  readonly getConfig: () => Promise<CostGoblinConfig>;
  readonly getDimensions: () => Promise<DimensionsConfig>;
  readonly getQueryDimensions: () => Promise<DimensionsConfig>;
  /** The cost scope every query applies. Rejects when the host's cost scope
   *  doesn't load, and tools let that fail the call: an answer without the
   *  user's metric and exclusion rules would read as the real cost. */
  readonly getCostScope: () => Promise<CostScopeConfig>;
  /** The workspace's budgets (none while budgets.yaml doesn't exist);
   *  rejects when the file doesn't load. A host without budgets leaves it
   *  out, and get_budgets says so. */
  readonly getBudgets?: () => Promise<BudgetsConfig>;
  readonly getAccountMap: () => Promise<Map<string, string>>;
  readonly getAccountReverseMap: () => Promise<Map<string, readonly string[]>>;
  readonly getOrgAccountsPath: () => Promise<string | undefined>;
  /** The workspace's source with its months on disk and the days they
   *  hold, as the host's own queries get them (none while onboarding;
   *  SeveralSourcesError for a workspace that lists several). Without it the tools list the
   *  months themselves and a range reads the months it touches only (see
   *  `periodsForRange` in core). */
  readonly getQueryProviders?: (tier: 'daily' | 'hourly') => Promise<readonly ProviderSourceSpec[]>;
  /** Which plugins run in the workspace. A new MCP session lists the tools of
   *  those that are on; without it (or when it rejects) every tool is listed. */
  readonly getPluginStatuses?: () => Promise<PluginStatuses>;
  readonly materializedBase: { getSource(dateRange: { readonly start: string; readonly end: string }, tier: string): string | undefined };
  readonly warmup: () => Promise<void>;
  /** The host app's clock: default date ranges and the data-lag figure anchor
   *  on it (pinned by COSTGOBLIN_NOW in e2e). Session timeouts keep Date. */
  readonly now: Clock;
}
