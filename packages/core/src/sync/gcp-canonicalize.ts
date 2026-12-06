import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalizeFocusFiles, FocusCanonicalizeError } from './focus-canonicalize.js';
import type { CanonicalizeConnection, CanonicalizeDialect } from './focus-canonicalize.js';

export type { CanonicalizeChunk, CanonicalizeConnection, CanonicalizeResultSet } from './focus-canonicalize.js';

/** BigQuery physically cannot emit the Parquet `MAP` that the query layer's
 *  `element_at(Tags, '<key>')` extraction needs, and the export carries none
 *  of the AWS extension columns the contract lists. So a GCP period is
 *  rewritten locally, once, on the way into `raw/daily-YYYY-MM/`, by the
 *  rewrite every non-AWS source goes through (`focus-canonicalize.ts`, which
 *  states what the output guarantees). This module is the GCP export's
 *  dialect of it.
 *
 *  The rewrite is schema-adaptive rather than a fixed projection: the FOCUS
 *  BigQuery export is in Preview and its column set is still moving, and the
 *  export recipe deliberately ships `SELECT *` so users never maintain
 *  mapping SQL. Every column the export carries is passed through unchanged;
 *  only the columns the contract constrains are normalized. */

/** The rewrite's error, under the name the GCP sync has always thrown. */
export { FocusCanonicalizeError as GcpCanonicalizeError };

/** Source columns with no defensible synthesis. Everything else the contract
 *  asks for is either derivable (`x_ServiceCode` from `x_ServiceId`) or
 *  honestly NULL (`x_Operation`, which is an AWS concept). A period missing
 *  one of these is not a FOCUS export and must fail loudly rather than
 *  produce a file that queries as all-zero. */
const REQUIRED_SOURCE_COLUMNS: readonly string[] = [
  'ChargePeriodStart',
  'SubAccountId',
  'BilledCost',
  'EffectiveCost',
  'ServiceName',
  'ChargeCategory',
];

/** Repeated `STRUCT<Key, Value, …>` fields that hold tags/labels, in
 *  precedence order: on a key collision the earlier source wins, so the list
 *  runs most-specific to broadest.
 *
 *  The GCP export calls its resource tags **`x_Tags`**, not the FOCUS-standard
 *  `Tags` — verified against a live export's schema, which has 55 columns and
 *  no `Tags` at all. Reading only `Tags` silently produced an empty tag map
 *  for every resource tag, with no error anywhere: exactly the failure this
 *  whole canonicalization step exists to prevent. `Tags` stays in the list for
 *  the day the export adopts the standard name; absent columns are skipped, so
 *  carrying both costs nothing.
 *
 *  `x_SystemLabels` is deliberately NOT here. Those are GCP-generated (machine
 *  spec, instance metadata), not cost-allocation tags, and merging them would
 *  bury the user's own keys in the dimension picker. */
const TAG_SOURCE_COLUMNS: readonly string[] = ['x_Tags', 'Tags', 'x_Labels', 'x_ProjectLabels'];

/** Google reserves the `goog-` label prefix for keys it generates itself.
 *
 *  Excluding `x_SystemLabels` wholesale is not enough: a live export puts
 *  `goog-resource-type` in **`x_Labels`**, the same column that carries the
 *  user's own labels — 20 of 60 rows in the first real export observed, next
 *  to a genuine `purpose` label on 9. Without this filter every GCP workspace
 *  gets a Google-generated key sitting in the dimension picker above the
 *  user's own, which is the outcome the `x_SystemLabels` exclusion already
 *  exists to prevent. */
const RESERVED_TAG_PREFIX = 'goog-';

const UNREADABLE = 'Could not read the downloaded export for this period';

const GCP_DIALECT: CanonicalizeDialect = {
  requiredSourceColumns: REQUIRED_SOURCE_COLUMNS,
  tagSourceColumns: TAG_SOURCE_COLUMNS,
  reservedTagPrefix: RESERVED_TAG_PREFIX,
  columns: 'fixed',
  unreadableMessage: UNREADABLE,
  missingColumnsMessage: missing =>
    `The downloaded export is missing FOCUS column(s) ${missing.join(', ')} — check that the bucket holds the FOCUS BigQuery export and not another billing export`,
  sourceLabel: 'GCP export',
};

export interface CanonicalizeOptions {
  /** Directory holding the period's raw export shards (`*.parquet`). */
  readonly stagingDir: string;
  /** File to write. Its parent directory is created if needed. */
  readonly outputPath: string;
  /** Reuse an open connection instead of creating an instance. Tests pass one;
   *  the sync path lets the module manage its own. */
  readonly connection?: CanonicalizeConnection | undefined;
  /** Instance memory cap. The sync worker's instance coexists with the query
   *  worker's, and DuckDB's default sizes for being the only one on the box. */
  readonly memoryGB?: number | undefined;
  readonly threads?: number | undefined;
}

export interface CanonicalizeResult {
  readonly rows: number;
  /** Contract columns that were not in the source and had to be synthesized
   *  or NULL-filled. Surfaced for the sync log — on a real export this should
   *  be exactly the AWS extension columns. */
  readonly synthesizedColumns: readonly string[];
}

/**
 * Rewrite one period's raw BigQuery-export shards into a single
 * contract-valid FOCUS 1.2 Parquet file.
 *
 * Throws `GcpCanonicalizeError` when the source can't be a FOCUS export
 * (no shards, or a required column missing from all of them) — the caller
 * turns that into a classified sync failure and leaves `raw/` untouched.
 */
export async function canonicalizeGcpPeriod(options: CanonicalizeOptions): Promise<CanonicalizeResult> {
  const { rows, synthesizedColumns } = await canonicalizeFocusFiles({
    // The shards are listed and handed over by name, never as a glob: see
    // `focusReadExpr`. Listing them also makes the empty-directory case an
    // explicit error rather than an opaque IO one.
    files: async () => {
      const shards = (await readdir(options.stagingDir).catch(() => [] as string[]))
        .filter(f => f.endsWith('.parquet'))
        .sort((x, y) => x.localeCompare(y))
        .map(f => join(options.stagingDir, f));
      if (shards.length === 0) {
        throw new FocusCanonicalizeError(`${UNREADABLE}: no .parquet shards were downloaded`);
      }
      return shards;
    },
    format: 'parquet',
    outputPath: options.outputPath,
    dialect: GCP_DIALECT,
    connection: options.connection,
    memoryGB: options.memoryGB,
    threads: options.threads,
  });
  return { rows, synthesizedColumns };
}
