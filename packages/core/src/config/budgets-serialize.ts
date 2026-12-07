import type { Budget, BudgetsConfig } from '../types/budgets.js';

interface YamlBudget {
  id: string;
  name: string;
  monthlyAmount: number;
  filters?: Record<string, string[]>;
}

function budgetToYaml(budget: Budget): YamlBudget {
  // Collected as entries, not assigned to an object key by key: a loaded
  // budget can filter on `__proto__` (see validateFilters), and assigning
  // that key sets the object's prototype. The filter would be dropped from
  // the file, or the filters written as the list it held.
  const filters: [string, string[]][] = [];
  for (const [id, values] of Object.entries(budget.filters)) {
    if (values !== undefined && values.length > 0) filters.push([id, values.map(String)]);
  }
  return {
    id: budget.id,
    name: budget.name,
    monthlyAmount: budget.monthlyAmount,
    ...(filters.length === 0 ? {} : { filters: Object.fromEntries(filters) }),
  };
}

/** YAML-ready shape of budgets.yaml. A budget for the whole bill has no
 *  `filters` key. */
export function budgetsConfigToYaml(config: BudgetsConfig): { budgets: YamlBudget[] } {
  return { budgets: config.budgets.map(budgetToYaml) };
}
