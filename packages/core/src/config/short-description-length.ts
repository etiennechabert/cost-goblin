import type { DimensionsConfig } from '../types/config.js';

/** The Short Description dimension's `maxLength`: how many characters the
 *  source cuts a short description to (`query/short-description.ts`).
 *
 *  Pure and dependency-free, so the renderer can import it through the browser
 *  entry for the editor's field. */

/** The source column the Short Description dimension reads. */
export const SHORT_DESCRIPTION_COLUMN = 'short_description';

/** The cut when the dimension sets no `maxLength` of its own. On a 13-month
 *  AWS workspace and a 7-month GCP one it leaves the descriptions behind 85%
 *  and 89% of the cost whole. */
export const DEFAULT_SHORT_DESCRIPTION_LENGTH = 50;
/** The lengths a dimension may set. Shorter than 10 names nothing; a
 *  description is at most a couple of hundred characters. */
export const MIN_SHORT_DESCRIPTION_LENGTH = 10;
export const MAX_SHORT_DESCRIPTION_LENGTH = 200;

/** `value` as a short-description length: a whole number within the bounds,
 *  or undefined for anything else (a config's `maxLength`, the editor's
 *  field). */
export function parseShortDescriptionLength(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  if (value < MIN_SHORT_DESCRIPTION_LENGTH || value > MAX_SHORT_DESCRIPTION_LENGTH) return undefined;
  return value;
}

/** The length the source cuts short descriptions to: the `maxLength` of the
 *  first built-in dimension on the column that sets a valid one, else the
 *  default. One length per workspace, since the column is one. */
export function shortDescriptionLength(dimensions: Pick<DimensionsConfig, 'builtIn'>): number {
  for (const d of dimensions.builtIn) {
    if (d.field !== SHORT_DESCRIPTION_COLUMN) continue;
    const length = parseShortDescriptionLength(d.maxLength);
    if (length !== undefined) return length;
  }
  return DEFAULT_SHORT_DESCRIPTION_LENGTH;
}
