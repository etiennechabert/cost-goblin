// The Tags plugin's contract with the renderer: its `CostApi` slice, the
// channel it is bridged on, and the types that cross the process boundary.
// Pure data and types: the sandboxed preload bundles this file through
// `@costgoblin/core/api`, so it may import types only.
import type { ChannelMap } from '@costgoblin/core/api';
import type { DateRange, DimensionId, Dollars, EntityRef, FilterMap } from '@costgoblin/core';

export interface MissingTagsParams {
  readonly dateRange: DateRange;
  readonly filters: FilterMap;
  readonly minCost: Dollars;
  readonly tagDimension: DimensionId;
  readonly origin?: string | undefined;
  /**
   * SQL LIKE patterns whose matching tag values are treated as missing in
   * addition to NULL and empty string. Common backfill placeholders like
   * `unknown-{team}` or `none` are not real tags — counting them as tagged
   * understates the true tagging gap. Pass an empty array to treat all
   * non-null non-empty values as tagged.
   */
  readonly placeholderPatterns?: readonly string[] | undefined;
}

/**
 * Default placeholder patterns used by query_missing_tags when the caller
 * does not specify any. Matches common backfill conventions seen in real
 * tagging pipelines.
 */
export const DEFAULT_PLACEHOLDER_PATTERNS: readonly string[] = [
  'unknown-%',
  'unknown_%',
  'unassigned-%',
  'unassigned_%',
  'none',
  'n/a',
  'tbd',
];

/**
 * Classification of an untagged resource line:
 *   - 'actionable'          → other resources in the same (service, service_category)
 *                             category ARE tagged, so this one is taggable and
 *                             missing. The work queue.
 *   - 'likely-untaggable'   → no resource in the same category has ever been
 *                             tagged in the dataset. Either AWS doesn't allow
 *                             it or the org never has. Hidden by default.
 */
export type MissingTagBucket = 'actionable' | 'likely-untaggable';

export interface MissingTagRow {
  readonly accountId: string;
  readonly accountName: string;
  readonly resourceId: string;
  readonly service: string;
  readonly serviceCategory: string;
  readonly cost: Dollars;
  readonly closestOwner: EntityRef | null;
  readonly bucket: MissingTagBucket;
  /** Fraction of this resource's category (service, service_category) that IS
   *  tagged, by cost. 0 for likely-untaggable, >0 for actionable. */
  readonly categoryTaggedRatio: number;
}

/** A single service/category slice of cost that is not attributable to a
 *  resource — tax, commitment purchases, credits, and usage lines with
 *  no resource_id (e.g. inter-AZ data transfer). Reconciles the missing-tag
 *  totals against the overall cost. */
export interface NonResourceCostRow {
  readonly service: string;
  readonly serviceCategory: string;
  readonly chargeCategory: string;
  readonly cost: Dollars;
}

export interface MissingTagsResult {
  readonly rows: readonly MissingTagRow[];
  /** Total untagged resources found (rows may be capped for performance). */
  readonly totalRows: number;
  /** Cost of actionable untagged resources — the total to chase. */
  readonly totalActionableCost: Dollars;
  /** Cost of resources in categories where nothing is ever tagged. */
  readonly totalLikelyUntaggableCost: Dollars;
  /** Cost of line items that are not resource-bound (tax, support, etc.). */
  readonly totalNonResourceCost: Dollars;
  readonly actionableCount: number;
  readonly likelyUntaggableCount: number;
  /** Unfiltered totals (before minCost) for "X out of Y" display. */
  readonly unfilteredActionableCount: number;
  readonly unfilteredActionableCost: Dollars;
  readonly unfilteredLikelyUntaggableCount: number;
  readonly unfilteredLikelyUntaggableCost: Dollars;
  readonly nonResourceRows: readonly NonResourceCostRow[];
}

/** The tags plugin: the spend a tag dimension leaves untagged. */
export interface TagsApi {
  queryMissingTags(params: MissingTagsParams): Promise<MissingTagsResult>;
}

export const tagsChannels = {
  queryMissingTags: { channel: 'query:missing-tags', args: 1 },
} satisfies ChannelMap<TagsApi>;
