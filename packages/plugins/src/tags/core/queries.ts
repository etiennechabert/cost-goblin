import { assertFiniteNumber, buildDateRangeWhere, resolveField, setupQuery } from '@costgoblin/core';
import type { ParameterizedQuery, QueryContextOptions } from '@costgoblin/core';
import { DEFAULT_PLACEHOLDER_PATTERNS } from '../api.js';
import type { MissingTagsParams } from '../api.js';

/**
 * Missing-tags classifier.
 *
 * Pass 1 (resources CTE): aggregate resource-bound usage line items by
 * resource_id. A resource is "tagged" if ANY of its line items in the window
 * has the target tag populated — tags can be added mid-month.
 *
 * Pass 2 (category_coverage CTE): per (service, service_category), compute the
 * cost-weighted ratio of cost that is tagged. A category with ratio = 0 is
 * "likely-untaggable": no resource in it has ever been tagged, so either AWS
 * doesn't allow it or the org never has. A category with ratio > 0 has proof
 * that it IS taggable, so untagged resources in it are "actionable".
 *
 * Returns one row per untagged resource with its category's tagged ratio and
 * bucket. The minCost threshold filters per-resource, after classification —
 * so a small untaggable resource is hidden the same way a small actionable
 * one is.
 */
export function buildMissingTagsQuery(
  params: MissingTagsParams,
  opts: QueryContextOptions,
): ParameterizedQuery {
  assertFiniteNumber(Number(params.minCost), 'minCost');
  const { qb, filterClauses, exclusionClauses, source } = setupQuery(params, 'daily', opts, { includeRawTags: true });
  const tagResolved = resolveField(params.tagDimension, opts.dimensions);

  // Use the raw_ column (before COALESCE fallback) when available, so that
  // resources with only an account-level fallback are still reported as untagged.
  const tagDim = tagResolved.dim !== null && !('field' in tagResolved.dim) ? tagResolved.dim : undefined;
  const hasRawColumn = tagDim?.accountTagFallback !== undefined && tagDim.tagName !== undefined && tagDim.tagName.length > 0 && opts.orgAccountsPath !== undefined;
  const tagCheckField = hasRawColumn ? `raw_${tagResolved.rawField}` : tagResolved.rawField;

  const whereConditions = [
    buildDateRangeWhere(qb, params.dateRange),
    // Resource-bound usage. In FOCUS, commitment-covered usage stays
    // ChargeCategory='Usage' (flagged via PricingCategory), so this covers
    // the CUR-era Usage/DiscountedUsage/SavingsPlanCoveredUsage slice.
    `charge_category = 'Usage'`,
    `resource_id IS NOT NULL AND resource_id != ''`,
    ...filterClauses,
    ...exclusionClauses,
  ];

  // Treat placeholder values (e.g. `unknown-cyber-security`, `none`, `n/a`)
  // as missing in addition to NULL and empty string. Without this, tagging
  // pipelines that backfill a placeholder to satisfy "non-empty" downstream
  // constraints would be counted as tagged and the gap would be understated.
  const placeholderPatterns = params.placeholderPatterns ?? DEFAULT_PLACEHOLDER_PATTERNS;
  const placeholderClauses = placeholderPatterns.map(pattern => {
    const placeholder = qb.addParam(pattern);
    return `${tagCheckField} NOT ILIKE ${placeholder}`;
  });
  const isTaggedExpr = [
    `${tagCheckField} IS NOT NULL`,
    `${tagCheckField} != ''`,
    ...placeholderClauses,
  ].join(' AND ');

  const sql = `
    WITH resources AS (
      SELECT
        account_id,
        account_name,
        service,
        service_category,
        resource_id,
        SUM(cost) AS cost,
        MAX(CASE WHEN ${isTaggedExpr} THEN 1 ELSE 0 END) AS has_tag,
        MAX(${tagResolved.rawField}) AS closest_owner
      FROM ${source}
      WHERE ${whereConditions.join(' AND ')}
      GROUP BY account_id, account_name, service, service_category, resource_id
    ),
    category_coverage AS (
      SELECT
        service,
        service_category,
        CASE
          WHEN SUM(cost) > 0 THEN SUM(CASE WHEN has_tag = 1 THEN cost ELSE 0 END) / SUM(cost)
          ELSE 0
        END AS tagged_ratio
      FROM resources
      GROUP BY service, service_category
    )
    SELECT
      r.account_id,
      r.account_name,
      r.resource_id,
      r.service,
      r.service_category,
      r.cost,
      r.closest_owner,
      c.tagged_ratio,
      CASE WHEN c.tagged_ratio > 0 THEN 'actionable' ELSE 'likely-untaggable' END AS bucket
    FROM resources r
    JOIN category_coverage c USING (service, service_category)
    WHERE r.has_tag = 0
    ORDER BY r.cost DESC
  `.trim();

  return { sql, params: qb.build().params };
}

/**
 * Non-resource cost: everything that's NOT a resource-bound Usage line.
 *   - charge_category != 'Usage': tax, support/commitment purchases,
 *     credits, adjustments.
 *   - resource_id empty on a Usage line: some data-transfer and misc charges
 *     are Usage but have no resource to attach tags to.
 *
 * Returns cost by (service, service_category, charge_category) for a sidebar
 * breakdown. These totals reconcile against the cost overview but are
 * inherently un-taggable at the resource level.
 */
export function buildNonResourceCostQuery(
  params: MissingTagsParams,
  opts: QueryContextOptions,
): ParameterizedQuery {
  const { qb, filterClauses, exclusionClauses, source } = setupQuery(params, 'daily', opts);

  const whereConditions = [
    buildDateRangeWhere(qb, params.dateRange),
    `(charge_category != 'Usage' OR resource_id IS NULL OR resource_id = '')`,
    ...filterClauses,
    ...exclusionClauses,
  ];

  const sql = `
    SELECT
      service,
      service_category,
      charge_category,
      SUM(cost) AS cost
    FROM ${source}
    WHERE ${whereConditions.join(' AND ')}
    GROUP BY service, service_category, charge_category
    HAVING SUM(cost) > 0
    ORDER BY cost DESC
  `.trim();

  return { sql, params: qb.build().params };
}

