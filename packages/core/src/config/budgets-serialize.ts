import type { Budget, BudgetsConfig } from '../types/budgets.js';

interface YamlBudget {
  id: string;
  name: string;
  monthlyAmount: number;
  filters?: Record<string, string[]>;
}

function budgetToYaml(budget: Budget): YamlBudget {
  const filters: Record<string, string[]> = {};
  for (const [id, values] of Object.entries(budget.filters)) {
    if (values !== undefined && values.length > 0) filters[id] = values.map(String);
  }
  return {
    id: budget.id,
    name: budget.name,
    monthlyAmount: budget.monthlyAmount,
    ...(Object.keys(filters).length === 0 ? {} : { filters }),
  };
}

/** YAML-ready shape of budgets.yaml. A budget for the whole bill has no
 *  `filters` key. */
export function budgetsConfigToYaml(config: BudgetsConfig): { budgets: YamlBudget[] } {
  return { budgets: config.budgets.map(budgetToYaml) };
}
