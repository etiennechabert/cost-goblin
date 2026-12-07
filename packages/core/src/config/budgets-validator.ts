import { asDimensionId, asDollars, asTagValue } from '../types/branded.js';
import type { DimensionId, TagValue } from '../types/branded.js';
import type { Budget, BudgetsConfig } from '../types/budgets.js';
import { assertArray, assertNumber, assertObject, assertString, ConfigValidationError, hasControlChar } from './validator.js';
import { migrateLegacyDimensionId } from './legacy-renames.js';

/** The longest budget name a save accepts. */
export const MAX_BUDGET_NAME_LENGTH = 80;
/** The most budgets a workspace holds: each one is forecast on its own. */
export const MAX_BUDGETS = 100;

function validateFilters(raw: unknown, ctx: string, liveDimensionIds: ReadonlySet<string> | undefined): Budget['filters'] {
  if (raw === undefined || raw === null) return {};
  assertObject(raw, ctx);
  const filters: Partial<Record<DimensionId, readonly TagValue[]>> = {};
  for (const [rawId, values] of Object.entries(raw)) {
    // A budget written before a dimension was renamed keeps reading (#515).
    const id = migrateLegacyDimensionId(rawId, liveDimensionIds);
    assertArray(values, `${ctx}.${id}`);
    if (values.length === 0) {
      throw new ConfigValidationError(`${ctx}.${id} must list at least one value`);
    }
    filters[asDimensionId(id)] = values.map((value, i) => {
      assertString(value, `${ctx}.${id}[${String(i)}]`);
      return asTagValue(value);
    });
  }
  return filters;
}

function validateBudget(raw: unknown, ctx: string, liveDimensionIds: ReadonlySet<string> | undefined): Budget {
  assertObject(raw, ctx);
  assertString(raw['id'], `${ctx}.id`);
  if (raw['id'].length === 0 || hasControlChar(raw['id'])) {
    throw new ConfigValidationError(`${ctx}.id must be a non-empty string`);
  }
  assertString(raw['name'], `${ctx}.name`);
  const name = raw['name'].trim();
  if (name.length === 0 || name.length > MAX_BUDGET_NAME_LENGTH || hasControlChar(name)) {
    throw new ConfigValidationError(`${ctx}.name must be 1 to ${String(MAX_BUDGET_NAME_LENGTH)} characters`);
  }
  assertNumber(raw['monthlyAmount'], `${ctx}.monthlyAmount`);
  if (!Number.isFinite(raw['monthlyAmount']) || raw['monthlyAmount'] <= 0) {
    throw new ConfigValidationError(`${ctx}.monthlyAmount must be a number above 0`);
  }
  return {
    id: raw['id'],
    name,
    monthlyAmount: asDollars(raw['monthlyAmount']),
    filters: validateFilters(raw['filters'], `${ctx}.filters`, liveDimensionIds),
  };
}

/** Validate a `{ budgets: [...] }` document. A filter's dimension id is not
 *  checked against the workspace's dimensions here: a budget on a dimension
 *  that was removed still loads, and reports the error as its own status
 *  instead of failing every budget. */
export function validateBudgets(raw: unknown, liveDimensionIds?: ReadonlySet<string>): BudgetsConfig {
  assertObject(raw, 'budgets');
  assertArray(raw['budgets'], 'budgets.budgets');
  if (raw['budgets'].length > MAX_BUDGETS) {
    throw new ConfigValidationError(`budgets.budgets holds more than ${String(MAX_BUDGETS)} budgets`);
  }
  const budgets = raw['budgets'].map((b, i) => validateBudget(b, `budgets[${String(i)}]`, liveDimensionIds));
  const seen = new Set<string>();
  for (const budget of budgets) {
    if (seen.has(budget.id)) throw new ConfigValidationError(`budgets: two budgets share the id "${budget.id}"`);
    seen.add(budget.id);
  }
  return { budgets };
}
