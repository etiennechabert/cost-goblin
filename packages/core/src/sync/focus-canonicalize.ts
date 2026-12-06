import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { logger } from '../logger/logger.js';
import { isSafeColumnIdentifier } from '../query/identifier-validator.js';
import { REQUIRED_FOCUS_COLUMNS } from './focus-contract.js';
import { MAX_FOCUS_ACCOUNT_NAMES } from './focus-account-names.js';

/** No export but AWS's is the query layer's contract as delivered: the
 *  contract lists two AWS extension columns, wants `Tags` as a Parquet `MAP`
 *  and reads costs as `DOUBLE`. So every other FOCUS source is rewritten
 *  locally, once, on the way into `raw/daily-YYYY-MM/`.
 *
 *  The rewrite is schema-adaptive rather than a fixed projection: every column
 *  a source carries is passed through, and only the columns the contract (or,
 *  for a generic source, the FOCUS specification) constrains are normalized.
 *
 *  What it guarantees about its output, for every dialect:
 *    - all `REQUIRED_FOCUS_COLUMNS` are physically present (`union_by_name`
 *      NULL-fills a column missing from *some* file in a glob, but a column
 *      missing from *every* file is still a binder error at query time)
 *    - `Tags` is `MAP(VARCHAR, VARCHAR)`
 *    - the four cost columns and `ConsumedQuantity` are `DOUBLE`
 *    - `ChargePeriodStart` is a naive UTC `TIMESTAMP`
 *
 *  Two dialects use it: the GCP BigQuery export (`gcp-canonicalize.ts`) and
 *  the generic FOCUS folder (`GENERIC_FOCUS_DIALECT`, below). */

export class FocusCanonicalizeError extends Error {
  readonly missingColumns: readonly string[];

  constructor(message: string, missingColumns: readonly string[] = []) {
    super(message);
    this.name = 'FocusCanonicalizeError';
    this.missingColumns = missingColumns;
  }
}

/** Contract columns whose values must be numeric for the cost expressions
 *  and the cross-provider union. BigQuery emits NUMERIC and Azure Decimal
 *  (both Parquet DECIMAL); DOUBLE matches what the AWS export delivers and
 *  what `buildSource` aggregates. */
const DOUBLE_COLUMNS: readonly string[] = [
  'BilledCost', 'EffectiveCost', 'ListCost', 'ContractedCost', 'ConsumedQuantity',
];

/** Contract columns the query layer treats as strings. Cast explicitly: a
 *  column that is entirely NULL in one month's export can come back with a
 *  non-VARCHAR physical type, which would then fight the other months in a
 *  `union_by_name` read. */
const VARCHAR_COLUMNS: readonly string[] = [
  'SubAccountId', 'SubAccountName', 'ServiceName', 'ServiceCategory', 'RegionId',
  'ResourceId', 'ChargeCategory', 'PricingCategory', 'CommitmentDiscountStatus',
  'ChargeDescription',
];

/** The FOCUS 1.2 columns outside the query contract, by the type the
 *  specification gives them. A generic source's files come from any vendor,
 *  as Parquet or as CSV, so the same column can arrive DECIMAL in one month
 *  and VARCHAR in the next: these are written with one type each, whatever
 *  the file held, so months read together and a later reader (currency,
 *  commitments) can rely on them. */
const FOCUS_DECIMAL_COLUMNS: readonly string[] = [
  'CommitmentDiscountQuantity', 'ContractedUnitPrice', 'ListUnitPrice', 'PricingQuantity',
  'PricingCurrencyContractedUnitPrice', 'PricingCurrencyEffectiveCost', 'PricingCurrencyListUnitPrice',
];

const FOCUS_DATETIME_COLUMNS: readonly string[] = [
  'BillingPeriodStart', 'BillingPeriodEnd', 'ChargePeriodEnd',
];

const FOCUS_STRING_COLUMNS: readonly string[] = [
  'AvailabilityZone', 'BillingAccountId', 'BillingAccountName', 'BillingAccountType', 'BillingCurrency',
  'CapacityReservationId', 'CapacityReservationStatus', 'ChargeClass', 'ChargeFrequency',
  'CommitmentDiscountCategory', 'CommitmentDiscountId', 'CommitmentDiscountName',
  'CommitmentDiscountType', 'CommitmentDiscountUnit', 'ConsumedUnit', 'InvoiceId', 'InvoiceIssuerName',
  'PricingCurrency', 'PricingUnit', 'ProviderName', 'PublisherName', 'RegionName', 'ResourceName',
  'ResourceType', 'ServiceSubcategory', 'SkuId', 'SkuPriceId', 'SubAccountType',
];

/** FOCUS columns the specification types as a JSON object, other than
 *  `Tags`. Written as JSON text. */
const FOCUS_JSON_COLUMNS: readonly string[] = ['SkuPriceDetails'];

/** What differs between the sources this module rewrites. */
export interface CanonicalizeDialect {
  /** Source columns with no defensible synthesis. A source missing one is
   *  not a FOCUS export and fails loudly rather than produce a file that
   *  queries as all-zero. */
  readonly requiredSourceColumns: readonly string[];
  /** Columns that hold tags, in precedence order: on a key collision the
   *  earlier source wins. Absent columns are skipped. */
  readonly tagSourceColumns: readonly string[];
  /** Tag keys with this prefix are dropped (Google's own `goog-` labels). */
  readonly reservedTagPrefix?: string | undefined;
  /** Whether the source is one vendor's export (`fixed`: only the contract
   *  columns are normalized, the rest pass through as delivered) or any
   *  vendor's (`focus`: every FOCUS 1.2 column is written with its
   *  specification type, and the contract's AWS columns are kept when the
   *  source has them). */
  readonly columns: 'fixed' | 'focus';
  /** The head of the error for a source that can't be read. */
  readonly unreadableMessage: string;
  /** The error naming the required columns a source lacks. */
  readonly missingColumnsMessage: (missing: readonly string[]) => string;
  /** How the source is named in the log (`GCP export column …`). */
  readonly sourceLabel: string;
}

/** Any vendor's FOCUS 1.2 files. `ChargePeriodStart`, the two costs,
 *  `ServiceName` and `ChargeCategory` are mandatory in the specification with
 *  no condition attached; `SubAccountId` is conditional (a vendor with no
 *  sub-accounts omits it), so it falls back to the billing account. */
export const GENERIC_FOCUS_DIALECT: CanonicalizeDialect = {
  requiredSourceColumns: ['ChargePeriodStart', 'BilledCost', 'EffectiveCost', 'ServiceName', 'ChargeCategory'],
  tagSourceColumns: ['Tags'],
  columns: 'focus',
  unreadableMessage: 'Could not read the FOCUS files for this period',
  missingColumnsMessage: missing =>
    `These files are missing FOCUS column(s) ${missing.join(', ')} — check that the folder holds FOCUS 1.2 cost and usage files and not another report`,
  sourceLabel: 'FOCUS file',
};

// ---------------------------------------------------------------------------
// DuckDB surface — the narrowest slice this module uses, so tests can hand in
// a live connection and the module never depends on the driver's full types.
// ---------------------------------------------------------------------------

export interface CanonicalizeChunk {
  readonly rowCount: number;
  getColumnVector(index: number): { getItem(row: number): unknown };
}

export interface CanonicalizeResultSet {
  readonly columnCount: number;
  fetchChunk(): Promise<CanonicalizeChunk | null>;
}

export interface CanonicalizeConnection {
  run(sql: string): Promise<CanonicalizeResultSet>;
}

/** The file formats a source can hold. A CSV may be gzip-compressed
 *  (`.csv.gz`): DuckDB tells by the extension. */
export type FocusFileFormat = 'parquet' | 'csv';

export interface FocusCanonicalizeOptions {
  /** The files to rewrite, as absolute paths, all of `format`; or a function
   *  that lists them once the connection is open, so a source that can't get
   *  one fails on that before anything is listed. */
  readonly files: readonly string[] | (() => Promise<readonly string[]>);
  readonly format: FocusFileFormat;
  /** File to write. Its parent directory is created if needed. */
  readonly outputPath: string;
  readonly dialect: CanonicalizeDialect;
  /** Keep only the rows of this billing period (`YYYY-MM`, see
   *  `billingPeriodSql`). Absent, every row of `files` is written. */
  readonly period?: string | undefined;
  /** Reuse an open connection instead of creating an instance. Tests pass one;
   *  the sync path lets the module manage its own. */
  readonly connection?: CanonicalizeConnection | undefined;
  /** Instance memory cap. The sync worker's instance coexists with the query
   *  worker's, and DuckDB's default sizes for being the only one on the box. */
  readonly memoryGB?: number | undefined;
  readonly threads?: number | undefined;
}

export interface FocusCanonicalizeResult {
  readonly rows: number;
  /** Contract columns that were not in the source and had to be synthesized
   *  or NULL-filled. Surfaced for the sync log. */
  readonly synthesizedColumns: readonly string[];
  /** The distinct `BillingCurrency` values written, sorted; empty when the
   *  source has no such column. */
  readonly currencies: readonly string[];
  /** Each sub-account written beside the name its rows give it, for the
   *  accounts that have one of their own (`columns: 'focus'` only; capped at
   *  `MAX_FOCUS_ACCOUNT_NAMES`). */
  readonly accountNames: readonly (readonly [id: string, name: string])[];
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** `path` as a `read_parquet` / `read_csv` list entry that names that one file.
 *
 *  DuckDB reads `*`, `?` and `[` in a path as glob syntax, in a list entry
 *  too, and falls back to the path as written only when the pattern matches
 *  nothing. These paths are the user's own folders and files: `export[1].csv`
 *  beside `export1.csv` read the second file, and `run[12]/` beside `run1/`
 *  the other folder's. Each of the three is wrapped in a class of its own,
 *  which matches that character and nothing else. */
function fileListEntry(path: string): string {
  return quoteLiteral(path.replaceAll(/[*?[]/g, ch => `[${ch}]`));
}

/** The `read_parquet` / `read_csv` call over `files`.
 *
 *  An EXPLICIT file list, never a `dir/*.parquet` glob: a folder called
 *  `CostGoblin [beta]` made `[beta]` a character class, so the glob matched
 *  nothing. Each entry is written so that it names its file and no other
 *  (`fileListEntry`).
 *
 *  A CSV is read with every column as text: sniffed types depend on the rows
 *  sampled, so the same column would be BIGINT in one month and VARCHAR in
 *  the next. The projection casts the columns it knows; the rest stay text. */
export function focusReadExpr(files: readonly string[], format: FocusFileFormat): string {
  const list = `[${files.map(fileListEntry).join(', ')}]`;
  return format === 'parquet'
    ? `read_parquet(${list}, union_by_name=true)`
    : `read_csv(${list}, header=true, all_varchar=true, union_by_name=true)`;
}

function vectorRows(chunk: CanonicalizeChunk, columns: number): unknown[][] {
  const vectors = Array.from({ length: columns }, (_, i) => chunk.getColumnVector(i));
  return Array.from({ length: chunk.rowCount }, (_, row) => vectors.map(v => v.getItem(row)));
}

/** Every row of a result, as its first `columns` values. */
export async function readRows(conn: CanonicalizeConnection, sql: string, columns: number): Promise<unknown[][]> {
  const result = await conn.run(sql);
  const rows: unknown[][] = [];
  for (;;) {
    const chunk = await result.fetchChunk();
    if (chunk === null || chunk.rowCount === 0) break;
    rows.push(...vectorRows(chunk, columns));
  }
  return rows;
}

/** Read back the column names and types DuckDB sees across every file.
 *  `union_by_name` makes this the union of all files' columns, so a
 *  header-only shard (a zero-row export still writes one file) contributes
 *  its schema without contributing rows. */
async function describeSource(conn: CanonicalizeConnection, sourceExpr: string): Promise<Map<string, string>> {
  const columns = new Map<string, string>();
  for (const [name, type] of await readRows(conn, `DESCRIBE SELECT * FROM ${sourceExpr}`, 2)) {
    if (typeof name === 'string') columns.set(name, typeof type === 'string' ? type : '');
  }
  return columns;
}

async function readSingleNumber(conn: CanonicalizeConnection, sql: string): Promise<number> {
  const value = (await readRows(conn, sql, 1))[0]?.[0];
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  return 0;
}

/** Text that ends in a time of day and a numeric UTC offset (`+02:00`,
 *  `-0500`, `+00`), as a SQL literal. A date alone ends in `-DD`, which is no
 *  offset: the time before it is what tells the two apart. */
const OFFSET_TEXT_PATTERN = String.raw`'[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?[+-][0-9]{2}(:?[0-9]{2})?$'`;

/** Normalize a date/time column to a naive UTC `TIMESTAMP`.
 *
 *  This is load-bearing, not cosmetic. BigQuery and AWS write TIMESTAMP with
 *  `isAdjustedToUTC=1`, which DuckDB reads back as `TIMESTAMP WITH TIME
 *  ZONE`; `::DATE` on that resolves in the *session* timezone, so a
 *  `2026-01-31 23:30 UTC` row becomes `2026-02-01` for anyone east of
 *  Greenwich — silently moving spend across a month boundary in the
 *  period-directory layout and in any reader that takes the raw column's day
 *  (`buildSource` takes the UTC day explicitly, `CHARGE_PERIOD_START_UTC_SQL`).
 *
 *  The conversion must be chosen from the observed type: applying
 *  `AT TIME ZONE 'UTC'` to an *already naive* TIMESTAMP shifts it the other
 *  way by the session offset, introducing the very bug it prevents.
 *
 *  Text (every CSV column) takes the plain cast when it ends in `Z` or in
 *  nothing, which reads it as UTC whatever the session. That cast IGNORES a
 *  numeric offset though (`2026-01-31T23:30:00-05:00` reads as 23:30, not as
 *  the 04:30 of the next day it is), so text ending in one goes through
 *  `TIMESTAMPTZ`, which applies it. */
function timestampExpr(column: string, sourceType: string): string {
  const ident = quoteIdent(column);
  const type = sourceType.toUpperCase();
  if (type.includes('WITH TIME ZONE')) return `CAST(${ident} AT TIME ZONE 'UTC' AS TIMESTAMP)`;
  if (type === 'VARCHAR') {
    return `CASE WHEN regexp_matches(${ident}, ${OFFSET_TEXT_PATTERN}) THEN CAST(CAST(${ident} AS TIMESTAMPTZ) AT TIME ZONE 'UTC' AS TIMESTAMP) ELSE CAST(${ident} AS TIMESTAMP) END`;
  }
  return `CAST(${ident} AS TIMESTAMP)`;
}

/** The billing period (`YYYY-MM`) a row is filed under, as SQL over a source
 *  with `columns`: the UTC month of its `BillingPeriodStart`, or of its
 *  `ChargePeriodStart` where the source has no billing period for it. The
 *  folder index and the rewrite both call this, so a file is always listed
 *  under the periods its rows are written to. */
export function billingPeriodSql(columns: ReadonlyMap<string, string>): string {
  const candidates = ['BillingPeriodStart', 'ChargePeriodStart']
    .filter(col => columns.has(col))
    .map(col => timestampExpr(col, columns.get(col) ?? ''));
  if (candidates.length === 0) return 'CAST(NULL AS VARCHAR)';
  const instant = candidates.length === 1 ? (candidates[0] ?? 'NULL') : `COALESCE(${candidates.join(', ')})`;
  return `strftime(${instant}, '%Y-%m')`;
}

const EMPTY_TAG_ENTRIES = `CAST([] AS STRUCT(k VARCHAR, v VARCHAR)[])`;

/** One tag column as a `STRUCT(k, v)[]`, by the type it arrives with:
 *
 *   - a Parquet `MAP` (AWS): its entries
 *   - a list of `STRUCT<Key, Value, …>` (the GCP label fields, which need not
 *     have identical struct members): each element's key and value
 *   - anything else is a JSON object, as text (Azure, every CSV) or as a
 *     nested value: parsed, and read as empty when it is not an object.
 *     Azure's older exports write the object without its braces
 *     (`"team": "a","env": "b"`), so a value not starting with `{` gets them.
 *
 *  A NULL becomes an empty list, so a row with no tags still yields an empty
 *  MAP rather than a NULL. */
function tagColumnEntries(column: string, sourceType: string): string {
  const ident = quoteIdent(column);
  const type = sourceType.toUpperCase();
  if (type.startsWith('MAP(')) {
    return `COALESCE(list_transform(map_entries(${ident}), lambda e: struct_pack(k := CAST(e.key AS VARCHAR), v := CAST(e.value AS VARCHAR))), ${EMPTY_TAG_ENTRIES})`;
  }
  if (type.startsWith('STRUCT(') && type.endsWith('[]')) {
    return `COALESCE(list_transform(${ident}, lambda t: struct_pack(k := t."Key", v := t."Value")), ${EMPTY_TAG_ENTRIES})`;
  }
  const text = type === 'VARCHAR' || type === 'JSON'
    ? `trim(CAST(${ident} AS VARCHAR))`
    : `CAST(to_json(${ident}) AS VARCHAR)`;
  const object = `CASE WHEN starts_with(${text}, '{') THEN ${text} ELSE '{' || ${text} || '}' END`;
  return `COALESCE(list_transform(map_entries(TRY_CAST(TRY_CAST(${object} AS JSON) AS MAP(VARCHAR, VARCHAR))), lambda e: struct_pack(k := e.key, v := e.value)), ${EMPTY_TAG_ENTRIES})`;
}

/** One flat `STRUCT(k, v)[]` merging every tag column the source carries, in
 *  the dialect's precedence order. */
function tagEntriesExpr(source: ReadonlyMap<string, string>, tagColumns: readonly string[]): string {
  const parts = tagColumns
    .filter(col => source.has(col))
    .map(col => tagColumnEntries(col, source.get(col) ?? ''));
  if (parts.length === 0) return EMPTY_TAG_ENTRIES;
  if (parts.length === 1) return parts[0] ?? EMPTY_TAG_ENTRIES;
  return `list_concat(${parts.join(', ')})`;
}

/** Fold the merged entry list into a `MAP(VARCHAR, VARCHAR)`.
 *
 *  `map_from_entries` throws `Invalid Input Error` — failing the whole
 *  period's COPY — on a duplicate or NULL key, and real exports produce
 *  both: the same name can appear as a resource tag and a project label, and
 *  a malformed label can carry a NULL key. So keys are de-duplicated and
 *  NULL-filtered first, and each surviving key takes the value of its first
 *  occurrence, which is what makes the tag columns' order a precedence rule.
 *  Quadratic in tags-per-row, which is fine at the handful of tags a billing
 *  row actually carries.
 *
 *  `reservedPrefix` drops the keys a vendor generates itself. Google reserves
 *  `goog-`, and excluding `x_SystemLabels` wholesale is not enough: a live
 *  export puts `goog-resource-type` in **`x_Labels`**, the same column that
 *  carries the user's own labels. */
function tagsExpr(reservedPrefix: string | undefined): string {
  const keep = reservedPrefix === undefined
    ? 'e.k IS NOT NULL'
    : `e.k IS NOT NULL AND NOT starts_with(e.k, ${quoteLiteral(reservedPrefix)})`;
  return `map_from_entries(list_transform(
      list_distinct(list_transform(list_filter(__tag_entries, lambda e: ${keep}), lambda e: e.k)),
      lambda k: struct_pack(k := k, v := list_filter(__tag_entries, lambda e: e.k = k)[1].v)))`;
}

interface Projection {
  readonly selectList: readonly string[];
  readonly synthesized: readonly string[];
}

/** The first non-empty of `candidates` the source has, as VARCHAR; NULL when
 *  it has none of them. */
function firstNonEmptyVarchar(source: ReadonlyMap<string, string>, candidates: readonly string[]): string {
  const present = candidates.filter(col => source.has(col)).map(col => `NULLIF(CAST(${quoteIdent(col)} AS VARCHAR), '')`);
  if (present.length === 0) return `CAST(NULL AS VARCHAR)`;
  return present.length === 1 ? (present[0] ?? 'NULL') : `COALESCE(${present.join(', ')})`;
}

/** A generic source's account columns. `SubAccountId` is conditional in
 *  FOCUS: a vendor with no sub-accounts omits it, and one that has them
 *  leaves it empty on charges billed to the account itself. The billing
 *  account is then the only thing an Account group-by can show, so both
 *  columns fall back to it, row by row. */
const GENERIC_ACCOUNT_SOURCES: Readonly<Record<string, readonly string[]>> = {
  SubAccountId: ['SubAccountId', 'BillingAccountId'],
  SubAccountName: ['SubAccountName', 'SubAccountId', 'BillingAccountName', 'BillingAccountId'],
};

/** A contract string column's expression. */
function varcharExpr(col: string, source: ReadonlyMap<string, string>, dialect: CanonicalizeDialect): string {
  const accountSources = dialect.columns === 'focus' ? GENERIC_ACCOUNT_SOURCES[col] : undefined;
  if (accountSources !== undefined) return firstNonEmptyVarchar(source, accountSources);
  if (source.has(col)) return `CAST(${quoteIdent(col)} AS VARCHAR)`;
  // SubAccountName is the one string column with a better answer than NULL:
  // the id is always present and reads far better in a group-by.
  return col === 'SubAccountName' && source.has('SubAccountId') ? `CAST("SubAccountId" AS VARCHAR)` : `CAST(NULL AS VARCHAR)`;
}

function jsonTextExpr(column: string, sourceType: string): string {
  const type = sourceType.toUpperCase();
  return type === 'VARCHAR' || type === 'JSON'
    ? `CAST(${quoteIdent(column)} AS VARCHAR)`
    : `CAST(to_json(${quoteIdent(column)}) AS VARCHAR)`;
}

/** The projection as it is built: what has been selected so far, and what
 *  the source had no column for. */
interface ProjectionDraft {
  readonly source: ReadonlyMap<string, string>;
  readonly dialect: CanonicalizeDialect;
  readonly generic: boolean;
  readonly selects: string[];
  readonly synthesized: string[];
  readonly emitted: Set<string>;
}

function emit(draft: ProjectionDraft, name: string, expr: string): void {
  draft.selects.push(`${expr} AS ${quoteIdent(name)}`);
  draft.emitted.add(name);
}

/** The contract columns every source is normalized to. */
function emitContractColumns(draft: ProjectionDraft): void {
  const { source, dialect } = draft;
  emit(draft, 'ChargePeriodStart', timestampExpr('ChargePeriodStart', source.get('ChargePeriodStart') ?? ''));

  for (const col of VARCHAR_COLUMNS) {
    if (!source.has(col)) draft.synthesized.push(col);
    emit(draft, col, varcharExpr(col, source, dialect));
  }

  for (const col of DOUBLE_COLUMNS) {
    if (source.has(col)) {
      emit(draft, col, `CAST(${quoteIdent(col)} AS DOUBLE)`);
    } else {
      draft.synthesized.push(col);
      emit(draft, col, `CAST(NULL AS DOUBLE)`);
    }
  }
}

/** `x_ServiceCode` is the AWS service code the marketplace re-attribution and
 *  the service dimension key off; a vendor's own service id plays the same
 *  role, with the display name as a last resort. */
function emitServiceCode(draft: ProjectionDraft): void {
  if (draft.generic && draft.source.has('x_ServiceCode')) {
    emit(draft, 'x_ServiceCode', `CAST(COALESCE("x_ServiceCode", "ServiceName") AS VARCHAR)`);
    return;
  }
  draft.synthesized.push('x_ServiceCode');
  emit(draft, 'x_ServiceCode', draft.source.has('x_ServiceId')
    ? `CAST(COALESCE("x_ServiceId", "ServiceName") AS VARCHAR)`
    : `CAST("ServiceName" AS VARCHAR)`);
}

/** Purely an AWS concept (the CUR operation). Materialized as NULL rather
 *  than omitted: a column absent from every file in a provider's glob is a
 *  binder error, not a NULL fill. */
function emitOperation(draft: ProjectionDraft): void {
  if (draft.generic && draft.source.has('x_Operation')) {
    emit(draft, 'x_Operation', `CAST("x_Operation" AS VARCHAR)`);
    return;
  }
  draft.synthesized.push('x_Operation');
  emit(draft, 'x_Operation', `CAST(NULL AS VARCHAR)`);
}

function emitSkuMeter(draft: ProjectionDraft): void {
  const hasSkuId = draft.source.has('SkuId');
  if (draft.source.has('SkuMeter')) {
    emit(draft, 'SkuMeter', hasSkuId
      ? `CAST(COALESCE("SkuMeter", "SkuId") AS VARCHAR)`
      : `CAST("SkuMeter" AS VARCHAR)`);
    return;
  }
  draft.synthesized.push('SkuMeter');
  emit(draft, 'SkuMeter', hasSkuId ? `CAST("SkuId" AS VARCHAR)` : `CAST(NULL AS VARCHAR)`);
}

/** The rest of the specification, one type per column (`columns: 'focus'`). */
function emitSpecColumns(draft: ProjectionDraft): void {
  const { source } = draft;
  for (const col of FOCUS_STRING_COLUMNS) if (source.has(col)) emit(draft, col, `CAST(${quoteIdent(col)} AS VARCHAR)`);
  for (const col of FOCUS_DECIMAL_COLUMNS) if (source.has(col)) emit(draft, col, `CAST(${quoteIdent(col)} AS DOUBLE)`);
  for (const col of FOCUS_DATETIME_COLUMNS) if (source.has(col)) emit(draft, col, timestampExpr(col, source.get(col) ?? ''));
  for (const col of FOCUS_JSON_COLUMNS) if (source.has(col)) emit(draft, col, jsonTextExpr(col, source.get(col) ?? ''));
}

/** Everything else the source carries, passed through.
 *
 *  Keeps a `SELECT *` export honest: schema additions and vendor `x_` columns
 *  reach the local archive even though nothing queries them yet. The
 *  source-only columns consumed above are not: carrying both `x_ServiceId`
 *  and the `x_ServiceCode` derived from it would just be two names for one
 *  value. A generic source keeps its `SkuId`, a FOCUS column. */
function emitPassthroughColumns(draft: ProjectionDraft): void {
  const { dialect } = draft;
  const consumed = new Set<string>(draft.generic ? dialect.tagSourceColumns : [...dialect.tagSourceColumns, 'x_ServiceId', 'SkuId']);
  for (const [name] of draft.source) {
    if (draft.emitted.has(name) || consumed.has(name)) continue;
    if (!isSafeColumnIdentifier(name)) {
      logger.warn(`Dropping ${dialect.sourceLabel} column with an unsafe name: ${name}`);
      continue;
    }
    draft.selects.push(quoteIdent(name));
  }
}

function buildProjection(source: ReadonlyMap<string, string>, dialect: CanonicalizeDialect): Projection {
  const draft: ProjectionDraft = {
    source,
    dialect,
    generic: dialect.columns === 'focus',
    selects: [],
    synthesized: [],
    emitted: new Set<string>(),
  };

  emitContractColumns(draft);
  // Contract columns only AWS exports carry.
  emitServiceCode(draft);
  emitOperation(draft);
  emitSkuMeter(draft);

  if (!dialect.tagSourceColumns.some(col => source.has(col))) draft.synthesized.push('Tags');
  emit(draft, 'Tags', tagsExpr(dialect.reservedTagPrefix));

  if (draft.generic) emitSpecColumns(draft);
  emitPassthroughColumns(draft);

  return { selectList: draft.selects, synthesized: draft.synthesized };
}

/**
 * Rewrite a set of one source's files into a single contract-valid FOCUS 1.2
 * Parquet file.
 *
 * Throws `FocusCanonicalizeError` when the source can't be a FOCUS export
 * (no files, or a required column missing from all of them) — the caller
 * turns that into a classified sync failure and leaves `raw/` untouched.
 */
export async function canonicalizeFocusFiles(options: FocusCanonicalizeOptions): Promise<FocusCanonicalizeResult> {
  // A caller-supplied connection belongs to the caller; one we create is ours
  // to close. A DuckDB instance is a native engine with its own buffer pool,
  // and a first sync of two years calls this once per period — leaving each
  // one open grows the sync worker's native memory monotonically.
  if (options.connection !== undefined) {
    return canonicalizeWithConnection(options.connection, options);
  }
  const owned = await createOwnedConnection(options);
  try {
    return await canonicalizeWithConnection(owned.connection, options);
  } finally {
    owned.close();
  }
}

async function canonicalizeWithConnection(
  conn: CanonicalizeConnection,
  options: FocusCanonicalizeOptions,
): Promise<FocusCanonicalizeResult> {
  const { dialect } = options;
  const files = typeof options.files === 'function' ? await options.files() : options.files;
  if (files.length === 0) {
    throw new FocusCanonicalizeError(`${dialect.unreadableMessage}: no files to read`);
  }
  const sourceExpr = focusReadExpr(files, options.format);

  let source: ReadonlyMap<string, string>;
  try {
    source = await describeSource(conn, sourceExpr);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new FocusCanonicalizeError(`${dialect.unreadableMessage}: ${message}`);
  }

  const missing = dialect.requiredSourceColumns.filter(col => !source.has(col));
  if (missing.length > 0) {
    throw new FocusCanonicalizeError(dialect.missingColumnsMessage(missing), missing);
  }

  const { selectList, synthesized } = buildProjection(source, dialect);
  const tagEntries = tagEntriesExpr(source, dialect.tagSourceColumns);
  const periodFilter = options.period === undefined
    ? ''
    : `\n    WHERE ${billingPeriodSql(source)} = ${quoteLiteral(options.period)}`;

  await mkdir(dirname(options.outputPath), { recursive: true });

  await conn.run(`
COPY (
  WITH __src AS (
    SELECT *, ${tagEntries} AS __tag_entries
    FROM ${sourceExpr}${periodFilter}
  )
  SELECT
    ${selectList.join(',\n    ')}
  FROM __src
) TO ${quoteLiteral(options.outputPath)} (FORMAT PARQUET, COMPRESSION SNAPPY)`);

  // Named the way the source files are, for the same reason: the path is
  // under the user's data directory, and must read as that one file.
  const outputExpr = `read_parquet([${fileListEntry(options.outputPath)}])`;
  const rows = await readSingleNumber(conn, `SELECT COUNT(*) FROM ${outputExpr}`);

  // A missing column here would mean the projection above and the contract
  // drifted apart — cheap to check, and it fails at sync time rather than at
  // the first query over the period.
  const output = await describeSource(conn, outputExpr);
  const notEmitted = REQUIRED_FOCUS_COLUMNS.filter(col => !output.has(col));
  if (notEmitted.length > 0) {
    throw new FocusCanonicalizeError(
      `Canonicalized output is missing required column(s) ${notEmitted.join(', ')}`,
      notEmitted,
    );
  }

  const currencies = dialect.columns === 'focus' && output.has('BillingCurrency')
    ? (await readRows(conn, `SELECT DISTINCT "BillingCurrency" FROM ${outputExpr} WHERE "BillingCurrency" IS NOT NULL ORDER BY 1`, 1))
        .flatMap(([value]) => typeof value === 'string' && value.length > 0 ? [value] : [])
    : [];

  // The name the rows give each sub-account, where it is one: not the id
  // again, which is what the billing-account fallback and some exports write.
  const accountNames = dialect.columns === 'focus'
    ? (await readRows(conn, `SELECT "SubAccountId", max("SubAccountName") FROM ${outputExpr}
        WHERE "SubAccountId" IS NOT NULL AND "SubAccountId" <> ''
          AND "SubAccountName" IS NOT NULL AND "SubAccountName" <> '' AND "SubAccountName" <> "SubAccountId"
        GROUP BY 1 ORDER BY 1 LIMIT ${String(MAX_FOCUS_ACCOUNT_NAMES)}`, 2))
        .flatMap(([id, name]): (readonly [string, string])[] => typeof id === 'string' && typeof name === 'string' ? [[id, name]] : [])
    : [];

  return { rows, synthesizedColumns: synthesized, currencies, accountNames };
}

/** A connection this module owns, paired with the teardown that releases both
 *  it and the instance behind it. */
export interface OwnedConnection {
  readonly connection: CanonicalizeConnection;
  readonly close: () => void;
}

/** A DuckDB instance of the sync worker's own, sized to share the machine
 *  with the query engine. The caller closes it. */
export async function createOwnedConnection(options: { readonly memoryGB?: number | undefined; readonly threads?: number | undefined } = {}): Promise<OwnedConnection> {
  // Dynamic so the native binding is only loaded by a workspace that actually
  // has a source to rewrite. NOT via `duckdb-lazy.ts`: that helper uses
  // `createRequire(import.meta.url)`, and esbuild rewrites `import.meta` to
  // `{}` when it bundles the sync worker as CJS, so the require factory would
  // be constructed with `undefined` and throw at load.
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const instance = await DuckDBInstance.create();
  // Everything after `create()` is guarded: the caller's `finally` only runs
  // once this function RESOLVES, so a failure in `connect()` or either `SET`
  // (a bad memoryGB, say) leaked a native engine — with its own buffer pool
  // and temp dir — for the life of the sync worker. One per failing period.
  // Inferred, not annotated as `CanonicalizeConnection`: that interface is the
  // narrow slice this module queries through, and `close` below needs the
  // driver's own `disconnectSync`.
  let conn: Awaited<ReturnType<typeof instance.connect>>;
  try {
    conn = await instance.connect();
    // memory_limit / threads are instance-global. This instance shares the box
    // with the query worker's, so it takes a deliberately small slice rather
    // than DuckDB's sole-tenant default.
    await conn.run(`SET memory_limit = '${String(options.memoryGB ?? 2)}GB'`);
    await conn.run(`SET threads = ${String(options.threads ?? 2)}`);
    // The session's zone is the machine's, and one read of several files
    // (`union_by_name`) casts a naive TIMESTAMP column to TIMESTAMPTZ in it
    // when another file has the column with a zone: that file's rows moved by
    // the machine's offset, across days and out of their billing period. In
    // UTC the cast changes nothing.
    await conn.run(`SET TimeZone = 'UTC'`);
  } catch (err: unknown) {
    try { instance.closeSync(); } catch { /* nothing to close */ }
    throw err;
  }
  return {
    connection: conn,
    close: () => {
      // Best effort: a teardown failure must not mask the canonicalization
      // error that sent us through the `finally`.
      try { conn.disconnectSync(); } catch { /* already gone */ }
      try { instance.closeSync(); } catch { /* already gone */ }
    },
  };
}
