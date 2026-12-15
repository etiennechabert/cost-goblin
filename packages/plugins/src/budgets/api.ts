// The Budgets plugin's contract with the renderer. Pure data and types: the
// sandboxed preload bundles this file through `@costgoblin/core/api`.
import type { BudgetsConfig, BudgetStatusParams, BudgetStatusResult } from '@costgoblin/core';
import type { ChannelMap } from '@costgoblin/core/api';

/** The budgets plugin: budgets.yaml and where each budget stands. */
export interface BudgetsApi {
  /** Monthly budgets (budgets.yaml). A workspace without the file has none;
   *  `getBudgets` rejects when the file exists but doesn't load.
   *  `saveBudgets` replaces the whole list, and refuses to add a filter on a
   *  dimension the workspace doesn't have (one a stored budget already has,
   *  on a dimension removed since, is kept). `queryBudgetStatus` forecasts
   *  each budget's month and says where it stands. */
  getBudgets(): Promise<BudgetsConfig>;
  saveBudgets(config: BudgetsConfig): Promise<void>;
  queryBudgetStatus(params: BudgetStatusParams): Promise<BudgetStatusResult>;
}

export const budgetsChannels = {
  getBudgets: { channel: 'budgets:get', args: 0 },
  saveBudgets: { channel: 'budgets:save', args: 1 },
  queryBudgetStatus: { channel: 'budgets:status', args: 1 },
} satisfies ChannelMap<BudgetsApi>;
