import { describe, expect, it } from 'vitest';
import { asDollars, asEntityRef } from '@costgoblin/core';
import { buildMissingTagsResult } from '../index.js';

describe('buildMissingTagsResult', () => {
  const resourceRows = [
    { account_id: '111', account_name: 'payments', resource_id: 'i-1', service: 'EC2', service_category: 'Compute', cost: 500, bucket: 'actionable', closest_owner: 'team-a', tagged_ratio: 0.8 },
    { account_id: '111', account_name: 'payments', resource_id: 'vol-1', service: 'EBS', service_category: 'Storage', cost: 5, bucket: 'actionable', closest_owner: '', tagged_ratio: 0.5 },
    { account_id: '222', account_name: 'search', resource_id: 'nat-1', service: 'VPC', service_category: 'Network', cost: 200n, bucket: 'likely-untaggable', closest_owner: null, tagged_ratio: 0 },
    { account_id: '222', account_name: 'search', resource_id: 'x-1', service: 'Other', service_category: 'Other', cost: 1, bucket: 'unexpected', closest_owner: 'team-b', tagged_ratio: 0.1 },
  ];
  const nonResourceRows = [
    { service: 'Tax', service_category: 'Tax', charge_category: 'Tax', cost: 40 },
    { service: 'Support', service_category: 'Support', charge_category: 'Purchase', cost: 10 },
  ];

  it('shapes each untagged resource, defaulting an unknown bucket to actionable and a blank owner to none', () => {
    const result = buildMissingTagsResult(resourceRows, [], 0);
    expect(result.rows[0]).toEqual({
      accountId: '111',
      accountName: 'payments',
      resourceId: 'i-1',
      service: 'EC2',
      serviceCategory: 'Compute',
      cost: asDollars(500),
      closestOwner: asEntityRef('team-a'),
      bucket: 'actionable',
      categoryTaggedRatio: 0.8,
    });
    expect(result.rows.map(r => r.closestOwner)).toEqual([asEntityRef('team-a'), null, null, asEntityRef('team-b')]);
    expect(result.rows.map(r => r.bucket)).toEqual(['actionable', 'actionable', 'likely-untaggable', 'actionable']);
  });

  it('applies minCost to the listed rows and filtered totals but not to the unfiltered totals', () => {
    const result = buildMissingTagsResult(resourceRows, nonResourceRows, 10);
    expect(result.rows.map(r => r.resourceId)).toEqual(['i-1', 'nat-1']);
    expect(result.totalRows).toBe(2);
    expect(result.actionableCount).toBe(1);
    expect(result.totalActionableCost).toBe(500);
    expect(result.likelyUntaggableCount).toBe(1);
    expect(result.totalLikelyUntaggableCost).toBe(200);
    expect(result.unfilteredActionableCount).toBe(3);
    expect(result.unfilteredActionableCost).toBe(506);
    expect(result.unfilteredLikelyUntaggableCount).toBe(1);
    expect(result.unfilteredLikelyUntaggableCost).toBe(200);
  });

  it('reports the non-resource spend separately', () => {
    const result = buildMissingTagsResult([], nonResourceRows, 0);
    expect(result.totalNonResourceCost).toBe(50);
    expect(result.nonResourceRows).toEqual([
      { service: 'Tax', serviceCategory: 'Tax', chargeCategory: 'Tax', cost: asDollars(40) },
      { service: 'Support', serviceCategory: 'Support', chargeCategory: 'Purchase', cost: asDollars(10) },
    ]);
    expect(result.rows).toEqual([]);
    expect(result.totalRows).toBe(0);
  });

  it('caps the listed rows at 5000 while counting every match', () => {
    const many = Array.from({ length: 5001 }, (_, i) => ({ resource_id: `r-${String(i)}`, cost: 1, bucket: 'actionable' }));
    const result = buildMissingTagsResult(many, [], 0);
    expect(result.rows).toHaveLength(5000);
    expect(result.totalRows).toBe(5001);
    expect(result.actionableCount).toBe(5001);
  });
});

