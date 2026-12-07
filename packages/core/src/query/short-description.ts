import type { ProviderType } from '../types/config.js';
import { DEFAULT_SHORT_DESCRIPTION_LENGTH, SHORT_DESCRIPTION_COLUMN, parseShortDescriptionLength } from '../config/short-description-length.js';
import { rewritesChargeDescription } from './provider-projection.js';
import { sqlStringLiteral } from './sql-escape.js';

/**
 * The `short_description` source column: what a charge is for, without the
 * parts of ChargeDescription that vary from one line item to the next.
 *
 * AWS writes ChargeDescription as one sentence per price: the unit price
 * first, then the unit and what it bills, often the region, and for some
 * charges an id (a reservation's ARN, a credit's number). So the same charge
 * has a description per price tier, per region and per reservation, and a
 * month of a large organization holds thousands of them. The text is also
 * free-form: nothing in the export carries the charge's name on its own.
 *
 * Cutting the text to its first characters keeps the price and loses the
 * name ("$0.048 per GB Data P"), so the variable parts are removed instead:
 * "$0.048 per GB Data Processed by NAT Gateways" reads
 * "GB Data Processed by NAT Gateways" at any price, in any region.
 *
 * Google's ChargeDescription is the SKU's name, with no price in it: nothing
 * is removed from a GCP row's.
 *
 * Either is then cut to a maximum length (50 characters unless the dimension
 * sets its own), with an ellipsis where it was longer. The cut is what makes
 * the column a dimension on GCP, and it is blunt on purpose: descriptions
 * that differ only past it become one value.
 */

/** A rewrite of the description: every match of `pattern` (RE2) becomes
 *  `replacement`. `all` rewrites every match, not the first only. */
interface Rewrite {
  readonly pattern: string;
  readonly replacement: string;
  readonly all?: true;
}

/** Billing's names for the parts of the world a region is in, as they open a
 *  region's name: "EU (Ireland)", "US East (N. Virginia)". Longest first
 *  where one starts another. */
const AWS_REGION_AREAS = [
  'US East', 'US West', 'EU', 'Europe', 'Asia Pacific', 'Canada West', 'Canada',
  'South America', 'Middle East', 'Africa', 'Israel', 'Mexico', 'AWS GovCloud', 'China',
].join('|');

/** Applied in order to an AWS ChargeDescription. Each removes one variable
 *  part; a description none of them matches is kept whole.
 *
 *  The values are what filters, saved views and cost-scope rules name, and
 *  what a rollup partition stores once the dimension is on: a change here
 *  changes them, so it bumps `SOURCE_PROJECTION_REVISION.aws`
 *  (provider-projection.ts), which re-rolls the AWS rollups. */
const AWS_REWRITES: readonly Rewrite[] = [
  // "AWS Marketplace software usage|eu-west-1|Cache Read Tokens": the product's
  // own name for the charge is the last part.
  { pattern: String.raw`^AWS Marketplace (hourly )?software usage\|[^|]*\|`, replacement: '' },
  // "Tax for product code AmazonEC2 usage type EUC1-…": the service and the
  // meter are dimensions of their own.
  { pattern: '^Tax for product code .*$', replacement: 'Tax' },
  // The unit price that opens the sentence, with the "per" or "for" after it:
  // "$0.048 per GB…", "USD 0.14 per …", "$ 8.057 per …", "0.000001 per …",
  // "5.00 USD per …". A number with no currency is a price only before "per"
  // ("1 year No Upfront Compute Savings Plan" keeps its 1).
  {
    pattern: String.raw`^((\$ ?|USD ?)[0-9][0-9.,]*\s+((per|for)\s+)?|[0-9][0-9.,]*( USD)?\s+per\s+)`,
    replacement: '',
  },
  // "Unused commitment for arn:aws:ec2:…:reserved-instances/…": one
  // description per reservation.
  { pattern: String.raw`\s+(for\s+)?arn:\S+`, replacement: '', all: true },
  // A credit's own numbers: ", credit id: 123, application type: …, credit
  // from account: 123456789012".
  { pattern: String.raw`,\s*(credit id|application type|credit from account):.*$`, replacement: '' },
  // The region, with the word that leads to it: "in EU (Ireland)",
  // "- US East (N. Virginia)", "recorded in EU (Dublin) region". Whole words
  // only: "QUEUE (FIFO)" ends in "EU (" and names no region, and the
  // "regional" after one keeps its first letters.
  {
    pattern: String.raw`\s*(\b(?i:in|for|from|to)\s+|-\s+|,\s+)?(the\s+)?\b(${AWS_REGION_AREAS})\s?\([^)]+\)(\s+(?i:region)\b)?`,
    replacement: '',
    all: true,
  },
  // A Spot price's zone: "Spot Instance-hour in EU (Ireland) in VPC Zone #4".
  { pattern: String.raw`\s+in VPC Zone #[0-9]+`, replacement: '' },
  // An id written out as a long hex number, such as a refund's line item.
  { pattern: String.raw`\s*:?\s*\b[0-9a-f]{24,}\b`, replacement: '', all: true },
  // What the removals leave behind: doubled spaces, a separator at an end.
  { pattern: String.raw`\s{2,}`, replacement: ' ', all: true },
  { pattern: String.raw`^[\s,-]+|[\s,-]+$`, replacement: '', all: true },
];

/** The short description of the AWS ChargeDescription `raw` (a SQL
 *  expression), as SQL: the rewrites in order, and the description itself
 *  when they leave nothing. A chain of regular expressions per value: run it
 *  once per description, not over every line item (see
 *  `shortDescriptionSource`). */
export function awsShortDescriptionSql(raw: string): string {
  let expr = raw;
  for (const { pattern, replacement, all } of AWS_REWRITES) {
    const options = all === true ? `, 'g'` : '';
    expr = `regexp_replace(${expr}, ${sqlStringLiteral(pattern)}, ${sqlStringLiteral(replacement)}${options})`;
  }
  return `COALESCE(NULLIF(${expr}, ''), ${raw}, '')`;
}

/** What ends a short description that was cut. */
export const SHORT_DESCRIPTION_ELLIPSIS = '…';

/** `value` (a SQL expression) cut to `maxLength` characters, with the
 *  ellipsis where it was longer. One regular expression, so `value` is
 *  written, and run, once: on AWS it is the whole rewrite. */
export function cutShortDescriptionSql(value: string, maxLength: number): string {
  const length = parseShortDescriptionLength(maxLength) ?? DEFAULT_SHORT_DESCRIPTION_LENGTH;
  const pattern = `(?s)^(.{${String(length)}}).+$`;
  const replacement = String.raw`\1` + SHORT_DESCRIPTION_ELLIPSIS;
  return `regexp_replace(${value}, ${sqlStringLiteral(pattern)}, ${sqlStringLiteral(replacement)})`;
}

/** A provider branch of the source, as the short description needs it: the
 *  provider's name and type, and the `read_parquet(...)` of its files. */
export interface ShortDescriptionBranch {
  readonly name: string;
  readonly type: ProviderType;
  readonly read: string;
}

/**
 * True when one of the SQL fragments a query writes around its source names
 * the column: what a caller asks before it leaves the column out of a source
 * (`BuildSourceOptions.shortDescription`).
 *
 * By text. Every reference the builders write is the column's bare name, so
 * fragments without the word read no such column. One that only holds the
 * word in a value, or in a longer name, counts as well: that keeps a join the
 * query did not need, and never drops one it did.
 */
export function namesShortDescription(fragments: readonly string[]): boolean {
  return fragments.some(sql => sql.includes(SHORT_DESCRIPTION_COLUMN));
}

/** How many distinct descriptions the join below holds. Far more than a
 *  workspace has (a 13-month read of a large AWS organization: 20,000), and
 *  not a limit on what is shortened: see `shortDescriptionSource`. */
const JOINED_DESCRIPTIONS = 100_000;

/**
 * `rows` (the provider branches' UNION ALL, which has `provider` and
 * `description`) with a `short_description` column added.
 *
 * The rewrite costs several regular expressions per value, and on line items
 * that is seconds per month of a large workspace. Descriptions repeat, so it
 * runs once per distinct description of the files read, and the result is
 * joined back to the rows by description.
 *
 * The shape is chosen for what DuckDB's optimizer does with it, measured on a
 * month of 28M line items:
 * - The join sits above the union, and its right side is one GROUP BY keyed
 *   by the description. A GROUP BY query that reads no `short_description`
 *   then loses the join and the scan behind it. Inside a branch, under the
 *   UNION ALL, the join is kept and every query pays for it.
 * - DuckDB drops the unread join from under an aggregate only, and not from
 *   under every one. A query that lists rows (ORDER BY … LIMIT, a window)
 *   keeps it, and so do an aggregate over a column a subquery computed and
 *   one with several COUNT(DISTINCT)s: each then reads every description a
 *   second time and probes the join once per line item (a trend query took
 *   72 ms where it took 31 ms, on 10M line items). Such a query asks for a
 *   source without the column when it names none
 *   (`BuildSourceOptions.shortDescription`, `namesShortDescription`).
 * - The LIMIT tells the planner the right side is small. It estimates a GROUP
 *   BY at most of its input's rows, so without one it builds the hash table
 *   on the line items and probes it with the descriptions (1.3 s where the
 *   other way round takes 0.3 s). It also keeps a filter on
 *   `short_description` above the GROUP BY: pushed below, the filter runs the
 *   rewrite on every line item.
 * - A row whose description the join does not hold (past the LIMIT) is
 *   rewritten on its own, so the LIMIT changes no value. A CASE, not a
 *   COALESCE over the two: DuckDB then runs the rewrite on those rows only.
 *   A line item without a description never gets there: the join holds no
 *   NULL to match it, so the CASE answers '' for it first.
 *
 * A description that is not rewritten (a GCP row's) is only cut, on the row:
 * one cheap expression, with no join behind it.
 *
 * `maxLength` is the cut (`shortDescriptionLength`). `joinedDescriptions` is
 * the LIMIT, for a test of the rows past it.
 */
export function shortDescriptionSource(
  rows: string,
  branches: readonly ShortDescriptionBranch[],
  options: { readonly maxLength?: number; readonly joinedDescriptions?: number } = {},
): string {
  const { maxLength = DEFAULT_SHORT_DESCRIPTION_LENGTH, joinedDescriptions = JOINED_DESCRIPTIONS } = options;
  const rewritten = branches.filter(b => rewritesChargeDescription(b.type));
  const asWritten = cutShortDescriptionSql('src_rows.description', maxLength);
  if (rewritten.length === 0) {
    return `(
    SELECT src_rows.*, ${asWritten} AS ${SHORT_DESCRIPTION_COLUMN}
    FROM (
    ${rows}
    ) AS src_rows
  )`;
  }
  const descriptions = rewritten
    .map(b => `SELECT ChargeDescription AS sd_raw FROM ${b.read}`)
    .join('\n        UNION ALL\n        ');
  const onItsOwn = cutShortDescriptionSql(awsShortDescriptionSql('src_rows.description'), maxLength);
  const joined = `CASE WHEN src_rows.description = '' THEN '' WHEN short_descriptions.sd_raw IS NULL THEN ${onItsOwn} ELSE short_descriptions.sd_short END`;
  // Only the rewritten providers' rows take the join's value: another
  // provider's description that happens to equal one of theirs is only cut.
  const names = rewritten.map(b => sqlStringLiteral(b.name)).join(', ');
  const shortDescription = rewritten.length === branches.length
    ? joined
    : `CASE WHEN src_rows.provider IN (${names}) THEN ${joined} ELSE ${asWritten} END`;
  return `(
    SELECT src_rows.*, ${shortDescription} AS ${SHORT_DESCRIPTION_COLUMN}
    FROM (
    ${rows}
    ) AS src_rows
    LEFT JOIN (
      SELECT sd_raw, ${cutShortDescriptionSql(awsShortDescriptionSql('sd_raw'), maxLength)} AS sd_short
      FROM (
        SELECT sd_raw FROM (
        ${descriptions}
        )
        GROUP BY sd_raw
        LIMIT ${String(Math.max(0, Math.trunc(joinedDescriptions)))}
      )
    ) AS short_descriptions ON src_rows.description = short_descriptions.sd_raw
  )`;
}
