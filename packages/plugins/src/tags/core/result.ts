import { asDollars, asEntityRef, toNum, toStr } from '@costgoblin/core';
import type { MissingTagBucket, MissingTagRow, MissingTagsResult, NonResourceCostRow } from '../api.js';

/** A row of a DuckDB result, keyed by column name. */
type ResultRow = Readonly<Record<string, unknown>>;

function toMissingTagBucket(v: unknown): MissingTagBucket {
  return v === 'likely-untaggable' ? 'likely-untaggable' : 'actionable';
}

export function buildMissingTagsResult(
  resourceRows: readonly ResultRow[],
  nonResourceRawRows: readonly ResultRow[],
  minCost: number,
): MissingTagsResult {
  const allRows: MissingTagRow[] = [];
  let unfilteredActionableCost = 0;
  let unfilteredLikelyUntaggableCost = 0;
  let unfilteredActionableCount = 0;
  let unfilteredLikelyUntaggableCount = 0;

  for (const row of resourceRows) {
    const cost = toNum(row['cost']);
    const bucket = toMissingTagBucket(row['bucket']);
    const closestOwner = typeof row['closest_owner'] === 'string' && row['closest_owner'].length > 0
      ? asEntityRef(row['closest_owner'])
      : null;

    allRows.push({
      accountId: toStr(row['account_id']),
      accountName: toStr(row['account_name']),
      resourceId: toStr(row['resource_id']),
      service: toStr(row['service']),
      serviceCategory: toStr(row['service_category']),
      cost: asDollars(cost),
      closestOwner,
      bucket,
      categoryTaggedRatio: toNum(row['tagged_ratio']),
    });

    if (bucket === 'actionable') {
      unfilteredActionableCost += cost;
      unfilteredActionableCount += 1;
    } else {
      unfilteredLikelyUntaggableCost += cost;
      unfilteredLikelyUntaggableCount += 1;
    }
  }

  const filtered = minCost > 0 ? allRows.filter(r => Number(r.cost) >= minCost) : allRows;
  let totalActionableCost = 0;
  let totalLikelyUntaggableCost = 0;
  let actionableCount = 0;
  let likelyUntaggableCount = 0;
  for (const r of filtered) {
    const cost = Number(r.cost);
    if (r.bucket === 'actionable') {
      totalActionableCost += cost;
      actionableCount += 1;
    } else {
      totalLikelyUntaggableCost += cost;
      likelyUntaggableCount += 1;
    }
  }

  const nonResourceRows: NonResourceCostRow[] = [];
  let totalNonResourceCost = 0;
  for (const row of nonResourceRawRows) {
    const cost = toNum(row['cost']);
    totalNonResourceCost += cost;
    nonResourceRows.push({
      service: toStr(row['service']),
      serviceCategory: toStr(row['service_category']),
      chargeCategory: toStr(row['charge_category']),
      cost: asDollars(cost),
    });
  }

  return {
    rows: filtered.slice(0, 5000),
    totalRows: filtered.length,
    totalActionableCost: asDollars(totalActionableCost),
    totalLikelyUntaggableCost: asDollars(totalLikelyUntaggableCost),
    totalNonResourceCost: asDollars(totalNonResourceCost),
    actionableCount,
    likelyUntaggableCount,
    unfilteredActionableCount,
    unfilteredActionableCost: asDollars(unfilteredActionableCost),
    unfilteredLikelyUntaggableCount,
    unfilteredLikelyUntaggableCost: asDollars(unfilteredLikelyUntaggableCost),
    nonResourceRows,
  };
}

