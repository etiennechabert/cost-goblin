/** SQL the source projections share. */

/** FOCUS's PricingCategory values, in the spec's casing. */
const FOCUS_PRICING_CATEGORIES: readonly string[] = ['Standard', 'Dynamic', 'Committed', 'Other'];

/** PricingCategory read case-insensitively and written in FOCUS's casing.
 *  Google's export writes 'standard' where its documentation and the spec say
 *  'Standard', which AWS writes: one category would show as two values. A
 *  value FOCUS doesn't define passes through. */
export function specCasedPricingCategory(prefix: string): string {
  const arms = FOCUS_PRICING_CATEGORIES.map(v => `WHEN '${v.toLowerCase()}' THEN '${v}'`).join(' ');
  return `CASE lower(${prefix}PricingCategory) ${arms} ELSE COALESCE(${prefix}PricingCategory, '') END`;
}
