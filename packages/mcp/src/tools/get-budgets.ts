import { asDateString, computeBudgetStatuses, daysBefore, freshnessCutoff, logger, monthRange } from '@costgoblin/core';
import type { Budget, BudgetMonthStatus, BudgetStanding } from '@costgoblin/core';
import type { McpContext } from '../context.js';
import { redactHome } from '../formatters/neutralize.js';
import type { Cell, Column, StructuredResult, Table } from '../formatters/result.js';
import { readDailyTotals } from './get-spend-forecast.js';
import { computeDataCoverage, resolveFormat, structuredToolResult } from './tool-helpers.js';

const STANDING_LABELS: Readonly<Record<BudgetStanding, string>> = {
  'under': 'Within budget',
  'on-track': 'On track',
  'at-risk': 'At risk',
  'over-forecast': 'Forecast over budget',
  'over': 'Over budget',
  'no-data': 'No data',
};

const STATUS_NOTE = '*Forecast = spend so far + the recent daily run rate for the days left, as get_spend_forecast computes it for the budget\'s scope. '
  + 'On track: even the high end of the likely range fits the budget. At risk: the forecast fits, the high end does not. '
  + 'Forecast over budget: the forecast is over, the spend so far is not. Over budget: the spend already is.*';

/** "service: A, B; tag_team: x", or "Whole bill" for a budget with no filter.
 *  The value of the rows with none is written `""`, as the tools' filters take
 *  it: left as it is, it would be a blank a reader can't tell from no value. */
function scopeOf(budget: Budget): string {
  const parts = Object.entries(budget.filters).map(([id, values]) => `${id}: ${(values ?? []).map(v => (v === '' ? '""' : v)).join(', ')}`);
  return parts.length === 0 ? 'Whole bill' : parts.join('; ');
}

/** Budget, Scope, Budget amount, Spent, Forecast, Likely high, Forecast vs budget, Status. */
function budgetRow(budget: Budget, status: BudgetMonthStatus): Cell[] {
  const head: Cell[] = [budget.name, scopeOf(budget), budget.monthlyAmount];
  // The message is a query error, which can hold a local path: it gets the
  // redaction toolError gives the errors that fail a whole call.
  if (status.kind === 'error') return [...head, null, null, null, null, `Could not be read: ${redactHome(status.message)}`];
  const { forecast } = status;
  if (forecast.status === 'no-data') return [...head, null, null, null, null, STANDING_LABELS['no-data']];
  if (forecast.status === 'complete') {
    return [...head, forecast.actual, forecast.actual, null, forecast.actual - budget.monthlyAmount, STANDING_LABELS[status.standing]];
  }
  return [...head, forecast.actual, forecast.total, forecast.high, forecast.total - budget.monthlyAmount, STANDING_LABELS[status.standing]];
}

export async function getBudgets(
  ctx: McpContext,
  params: { month?: string | undefined; format?: string | undefined },
): Promise<{ content: [{ type: 'text'; text: string }] }> {
  const format = resolveFormat(params.format);
  if (ctx.getBudgets === undefined) throw new Error('Budgets are not available from this host.');
  const { budgets } = await ctx.getBudgets();
  const { lagDays } = await ctx.getCostScope();
  const nowMs = ctx.now();
  const cutoff = freshnessCutoff(nowMs, lagDays);
  // The month today is in, not the month of the cutoff, as get_spend_forecast.
  const month = params.month ?? daysBefore(nowMs, 0).slice(0, 7);
  const period = monthRange(month);
  if (period === null) throw new Error(`month must be YYYY-MM, got: ${month}`);
  const title = `Budgets (${month})`;

  if (budgets.length === 0) {
    const result: StructuredResult = { title, notes: ['*No budgets are set. Budgets are created on the Budgets page of the app.*'] };
    return structuredToolResult(result, format);
  }

  const { statuses } = await computeBudgetStatuses({ budgets, month, cutoff }, (range, filters) => readDailyTotals(ctx, range, filters));
  logger.info('get-budgets', { month, budgets: budgets.length });

  // The days the forecasts could read: the month's, up to the cutoff.
  const readableEnd = [period.end, cutoff].sort((a, b) => a.localeCompare(b))[0] ?? cutoff;
  const coverage = await computeDataCoverage(ctx, { start: period.start, end: asDateString(readableEnd) });
  const monthIsOver = statuses.some(s => s.status.kind === 'forecast' && s.status.forecast.status === 'complete');
  const columns: Column[] = [
    { key: 'budget', header: 'Budget' },
    { key: 'scope', header: 'Scope' },
    { key: 'monthly_budget', header: 'Monthly budget', type: 'currency' },
    { key: 'spent', header: 'Spent', type: 'currency' },
    { key: 'forecast', header: monthIsOver ? 'Total' : 'Forecast', type: 'currency' },
    { key: 'likely_high', header: 'Likely high', type: 'currency' },
    { key: 'vs_budget', header: 'vs budget', type: 'delta' },
    { key: 'status', header: 'Status' },
  ];
  const table: Table = { title: 'Budgets', columns, rows: statuses.map(s => budgetRow(s.budget, s.status)) };
  const notes = monthIsOver ? ['*The month is over: these are its actual totals, not forecasts.*'] : [STATUS_NOTE];
  return structuredToolResult({ title, coverage, notes, tables: [table] }, format);
}
