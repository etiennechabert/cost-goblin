import { asDollars, asEntityRef, meetsTrendThresholds, toNum, toStr, trendPercentChange } from '@costgoblin/core';
import type { TrendResult, TrendRow } from '@costgoblin/core';

/** A row of a DuckDB result, keyed by column name. */
type ResultRow = Readonly<Record<string, unknown>>;

export function buildTrendResult(rows: readonly ResultRow[], deltaThreshold: number, percentThreshold: number): TrendResult {
  const increases: TrendRow[] = [];
  const savings: TrendRow[] = [];
  let totalIncrease = 0;
  let totalSavings = 0;

  for (const row of rows) {
    const entity = toStr(row['entity']);
    const currentCost = toNum(row['current_cost']);
    const previousCost = toNum(row['previous_cost']);
    const delta = toNum(row['delta']);
    const percentChange = toNum(row['percent_change']);

    if (!meetsTrendThresholds({ currentCost, previousCost, delta, percentChange }, deltaThreshold, percentThreshold)) continue;

    const trendRow: TrendRow = {
      entity: asEntityRef(entity),
      currentCost: asDollars(currentCost),
      previousCost: asDollars(previousCost),
      delta: asDollars(delta),
      percentChange,
    };

    if (delta > 0) {
      increases.push(trendRow);
      totalIncrease += delta;
    } else {
      savings.push(trendRow);
      totalSavings += Math.abs(delta);
    }
  }

  return {
    increases,
    savings,
    totalIncrease: asDollars(totalIncrease),
    totalSavings: asDollars(totalSavings),
  };
}

/** Sum delta + costs for trend rows sharing the same entity, then recompute
 *  percentChange against the merged previous total (avoids averaging
 *  percentages, which would lie when one merged side is much larger). */
export function mergeTrendRowsByEntity(rows: readonly TrendRow[]): TrendRow[] {
  const map = new Map<string, { currentCost: number; previousCost: number; delta: number }>();
  for (const r of rows) {
    const key: string = r.entity;
    const existing = map.get(key);
    if (existing === undefined) {
      map.set(key, { currentCost: r.currentCost, previousCost: r.previousCost, delta: r.delta });
    } else {
      existing.currentCost += r.currentCost;
      existing.previousCost += r.previousCost;
      existing.delta += r.delta;
    }
  }
  return [...map.entries()].map(([entity, d]) => ({
    entity: asEntityRef(entity),
    currentCost: asDollars(d.currentCost),
    previousCost: asDollars(d.previousCost),
    delta: asDollars(d.delta),
    percentChange: trendPercentChange(d.currentCost, d.previousCost),
  })).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}
