import { asDimensionId, asDollars, asTagValue } from '../types/branded.js';
import type { DimensionId, TagValue } from '../types/branded.js';
import type { Budget, BudgetsConfig } from '../types/budgets.js';
import { assertArray, assertNumber, assertObject, assertString, ConfigValidationError, hasControlChar } from './validator.js';
import { isRetiredDimensionId, migrateLegacyDimensionId } from './legacy-renames.js';
import { logger } from '../logger/logger.js';

/** The longest budget name a save accepts. */
export const MAX_BUDGET_NAME_LENGTH = 80;
/** The most budgets a workspace holds: each one is forecast on its own. */
export const MAX_BUDGETS = 100;

function validateFilters(raw: unknown, ctx: string, liveDimensionIds: ReadonlySet<string> | undefined): Budget['filters'] {
  if (raw === undefined || raw === null) return {};
  assertObject(raw, ctx);
  // Collected in a Map, not assigned to an object: the ids come from a file
  // that can be shared, and assigning the key `__proto__` sets the object's
  // prototype, so that filter would vanish and the budget read as one for
  // the whole bill.
  const filters = new Map<DimensionId, readonly TagValue[]>();
  for (const [rawId, values] of Object.entries(raw)) {
    // A budget written before a dimension was renamed keeps reading (#515).
    const id = asDimensionId(migrateLegacyDimensionId(rawId, liveDimensionIds));
    if (isRetiredDimensionId(id) && liveDimensionIds?.has(id) !== true) {
      logger.warn(`${ctx}: dropped the filter on the retired dimension "${id}"`);
      continue;
    }
    assertArray(values, `${ctx}.${id}`);
    if (values.length === 0) {
      throw new ConfigValidationError(`${ctx}.${id} must list at least one value`);
    }
    // An id from before a rename beside the one it became: neither list is
    // the filter, so it is refused rather than one of them dropped.
    if (filters.has(id)) {
      throw new ConfigValidationError(`${ctx} names the dimension "${id}" twice`);
    }
    filters.set(id, values.map((value, i) => {
      assertString(value, `${ctx}.${id}[${String(i)}]`);
      return asTagValue(value);
    }));
  }
  return Object.fromEntries(filters);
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
