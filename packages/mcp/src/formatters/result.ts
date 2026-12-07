import { UNKNOWN_WORKSPACE_CURRENCY, type WorkspaceCurrency } from '@costgoblin/core';
import { markdownTable, type ColumnDef, type Alignment } from './markdown-table.js';
import { formatDollars, formatPercent, formatDelta, formatNumber } from './cost.js';
import { toSingleLine } from './neutralize.js';

export type ResponseFormat = 'markdown' | 'json' | 'csv';

export interface DataCoverage {
  readonly availableMonths: readonly string[];
  readonly latestDay: string | null;
  readonly earliestDay: string | null;
  readonly lagDays: number | null;
  readonly totalDays: number | null;
  /** Months between earliest and latest available with NO data (global gaps). */
  readonly missingPeriods: readonly string[];
  /** Months from the requested range with no data. */
  readonly missingInRange: readonly string[];
  /** The day the requested range was cut back to by the cost scope's
   *  freshness lag; absent when it was not cut. */
  readonly cappedAt?: string;
  /** The currency of every amount in the answer: the one the synced files
   *  bill in, or the one the queries convert them to. */
  readonly currency: WorkspaceCurrency;
}

/** What the banner says about the currency of the amounts, or null while it
 *  is not known. Over mixed currencies it names who bills in what: a model
 *  must not read a sum across those providers as an amount of money. */
function currencyNote(currency: WorkspaceCurrency): string | null {
  switch (currency.kind) {
    case 'unknown': return null;
    case 'single': return `Amounts are in ${currency.code}`;
    case 'converted': {
      // Named so a client can square a figure with the provider's own bill,
      // which is in the other currency.
      const from = currency.from.map(p => `${String(p.provider)} bills in ${p.codes.join(' and ')}`).join(', ');
      return `Amounts are in ${currency.code}: ${from}, converted with the exchange rate of each invoice month in the provider's own billing export`;
    }
    case 'mixed': {
      const billsIn = currency.providers.map(p => `${String(p.provider)} in ${p.codes.join(' and ')}`).join(', ');
      // One provider whose own files hold two currencies: splitting by
      // provider separates nothing, so the note does not advise it.
      const advice = currency.providers.length > 1
        ? 'a total across those providers is not a real amount, so group or filter by provider and name the currency of each figure'
        : 'a total across them is not a real amount, so give no figure as an amount of one currency';
      return `Amounts are in mixed currencies (${billsIn}) and are added as billed, without conversion: ${advice}`;
    }
  }
}

/** The currency of an answer that carries no coverage banner (which names it
 *  otherwise), as a sentence, or null when there is nothing to say. Without
 *  it, the amounts of a workspace that mixes currencies would stand with no
 *  sign and no reason, and json or csv, which carry bare numbers, would name
 *  no currency at all. */
function standaloneCurrencyNote(result: StructuredResult): string | null {
  if (result.coverage !== undefined || result.currency === undefined) return null;
  const note = currencyNote(result.currency);
  return note === null ? null : `${note}.`;
}

function lagWord(lagDays: number): string {
  if (lagDays === 0) return 'today';
  if (lagDays === 1) return '1 day ago';
  return `${String(lagDays)} days ago`;
}

export function dataCoverageBanner(coverage: DataCoverage): string {
  if (coverage.availableMonths.length === 0) {
    return '*Data coverage: no synced data found.*';
  }
  const parts: string[] = [];
  const currency = currencyNote(coverage.currency);
  if (coverage.earliestDay !== null && coverage.latestDay !== null && coverage.totalDays !== null) {
    parts.push(`${coverage.earliestDay} to ${coverage.latestDay} (${String(coverage.totalDays)} days)`);
  }
  if (coverage.latestDay !== null && coverage.lagDays !== null) {
    parts.push(`Latest day: ${coverage.latestDay} (${lagWord(coverage.lagDays)})`);
  }
  if (coverage.cappedAt !== undefined) {
    parts.push(`Your requested range stops at ${coverage.cappedAt}: the cost scope's freshness lag leaves out the newer days, whose billing data is still being consolidated`);
  }
  if (coverage.missingInRange.length > 0) {
    parts.push(`Missing periods in your requested range: ${coverage.missingInRange.join(', ')}`);
  } else if (coverage.missingPeriods.length > 0) {
    parts.push(`Missing periods: ${coverage.missingPeriods.join(', ')}`);
  }
  if (currency !== null) parts.push(currency);
  return `*Data coverage: ${parts.join('. ')}.*`;
}

export type CellType = 'string' | 'currency' | 'percent' | 'change' | 'number' | 'delta';

export type Cell = string | number | null;

/** How markdown prints a `number` cell: 'abbreviated' (the default) rounds it
 *  like a count (1.5k, 2.3M), 'exact' prints the value as it is. Markdown
 *  only, like `align`: json and csv always carry the value as it is. */
export type NumberStyle = 'abbreviated' | 'exact';

export interface Column {
  readonly key: string;
  readonly header: string;
  readonly type?: CellType;
  readonly align?: Alignment;
  readonly numberStyle?: NumberStyle;
}

export interface Table {
  readonly title?: string;
  readonly columns: readonly Column[];
  readonly rows: readonly (readonly Cell[])[];
  readonly footer?: string;
}

export interface MetaField {
  readonly label: string;
  readonly value: string | number;
  readonly type?: CellType;
}

export interface StructuredResult {
  readonly title: string;
  readonly meta?: readonly MetaField[];
  readonly notes?: readonly string[];
  readonly tables?: readonly Table[];
  readonly coverage?: DataCoverage;
  /** The currency of the amounts, for an answer with no `coverage` (which
   *  names it otherwise). Without either, amounts are written in dollars. */
  readonly currency?: WorkspaceCurrency;
}

/** The currency a result's amounts are written in. */
function currencyOf(result: StructuredResult): WorkspaceCurrency {
  return result.currency ?? result.coverage?.currency ?? UNKNOWN_WORKSPACE_CURRENCY;
}

function formatCell(value: Cell, type: CellType | undefined, currency: WorkspaceCurrency, numberStyle?: NumberStyle): string {
  if (value === null) return '';
  if (type === undefined || type === 'string') {
    return typeof value === 'string' ? value : String(value);
  }
  if (typeof value !== 'number') return value;
  switch (type) {
    case 'currency': return formatDollars(value, currency);
    case 'percent': return Number.isFinite(value) ? `${value.toFixed(1)}%` : 'N/A';
    case 'change': return formatPercent(value);
    case 'delta': return formatDelta(value, currency);
    case 'number': return numberStyle === 'exact' ? String(value) : formatNumber(value);
  }
}

function defaultAlign(type: CellType | undefined, explicit: Alignment | undefined): Alignment {
  if (explicit !== undefined) return explicit;
  if (type === 'currency' || type === 'percent' || type === 'change' || type === 'delta' || type === 'number') return 'right';
  return 'left';
}

function formatTableMarkdown(table: Table, currency: WorkspaceCurrency): string {
  const colDefs: ColumnDef[] = table.columns.map(c => ({
    header: c.header,
    align: defaultAlign(c.type, c.align),
  }));
  const rows = table.rows.map(row => row.map((cell, i) => {
    const column = table.columns[i];
    return formatCell(cell, column?.type, currency, column?.numberStyle);
  }));
  const sections: string[] = [];
  if (table.title !== undefined && table.title.length > 0) {
    sections.push(`### ${toSingleLine(table.title)}`, '');
  }
  sections.push(markdownTable(colDefs, rows));
  // The blank line is load-bearing: without it GFM reads the footer as one
  // more table row. truncateFooter used to supply it as a leading newline;
  // flattening would turn that into a literal backslash-n, so trim and add it.
  const footer = table.footer?.trim() ?? '';
  if (footer.length > 0) {
    sections.push('', toSingleLine(footer));
  }
  return sections.join('\n');
}

export function formatAsMarkdown(result: StructuredResult): string {
  const parts: string[] = [];
  const currency = currencyOf(result);
  // Titles, meta, notes and footers can carry billing/config values: each is
  // flattened to one line so a value cannot start a line of its own.
  if (result.coverage !== undefined) {
    parts.push(toSingleLine(dataCoverageBanner(result.coverage)), '');
  }
  const currencyLine = standaloneCurrencyNote(result);
  if (currencyLine !== null) parts.push(toSingleLine(`*${currencyLine}*`), '');
  parts.push(`## ${toSingleLine(result.title)}`, '');
  if (result.meta !== undefined) {
    for (const field of result.meta) {
      parts.push(`**${toSingleLine(field.label)}**: ${toSingleLine(formatCell(field.value, field.type, currency))}`);
    }
    parts.push('');
  }
  if (result.notes !== undefined) {
    for (const note of result.notes) {
      parts.push(toSingleLine(note), '');
    }
  }
  if (result.tables !== undefined) {
    for (let i = 0; i < result.tables.length; i++) {
      const table = result.tables[i];
      if (table === undefined) continue;
      parts.push(formatTableMarkdown(table, currency));
      if (i < result.tables.length - 1) parts.push('');
    }
  }
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}

interface JsonTable {
  readonly title?: string;
  readonly columns: readonly { key: string; header: string; type: CellType }[];
  readonly rows: readonly (readonly Cell[])[];
  readonly footer?: string;
}

interface JsonMetaField {
  readonly label: string;
  readonly value: string | number;
  readonly type: CellType;
}

interface JsonResult {
  readonly title: string;
  readonly coverage?: DataCoverage;
  /** The currency of an answer with no `coverage`, which carries it otherwise. */
  readonly currency?: WorkspaceCurrency;
  readonly meta?: readonly JsonMetaField[];
  readonly notes?: readonly string[];
  readonly tables?: readonly JsonTable[];
}

export function formatAsJson(result: StructuredResult): string {
  const out: JsonResult = {
    title: result.title,
    ...(result.coverage !== undefined ? { coverage: result.coverage } : {}),
    ...(result.coverage === undefined && result.currency !== undefined ? { currency: result.currency } : {}),
    ...(result.meta !== undefined ? {
      meta: result.meta.map(f => ({ label: f.label, value: f.value, type: f.type ?? 'string' })),
    } : {}),
    ...(result.notes !== undefined && result.notes.length > 0 ? { notes: result.notes } : {}),
    ...(result.tables !== undefined ? {
      tables: result.tables.map(t => ({
        ...(t.title !== undefined ? { title: t.title } : {}),
        columns: t.columns.map(c => ({ key: c.key, header: c.header, type: c.type ?? 'string' })),
        rows: t.rows,
        ...(t.footer !== undefined && t.footer.length > 0 ? { footer: t.footer.trim() } : {}),
      })),
    } : {}),
  };
  return JSON.stringify(out, null, 2);
}

/** RFC 4180 quoting, plus a quote for any value that starts with `#`: this
 *  format marks its own title/meta/note/footer lines with a leading `#`, so a
 *  data row or header must never start with a bare one. */
function csvEscape(value: string): string {
  if (value.startsWith('#') || /[",\n\r]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

function cellToCsv(value: Cell, type: CellType | undefined): string {
  if (value === null) return '';
  if (typeof value === 'number') {
    if (type === 'currency' || type === 'delta') return value.toFixed(2);
    if (type === 'percent' || type === 'change') return value.toFixed(2);
    return String(value);
  }
  return value;
}

/** A table's CSV lines, quoted but NOT yet flattened — formatAsCsv flattens
 *  each line last, so quoting sees the raw value. */
function tableToCsvLines(table: Table): string[] {
  const lines: string[] = [];
  if (table.title !== undefined && table.title.length > 0) lines.push(`# ${table.title}`);
  lines.push(table.columns.map(c => csvEscape(c.header)).join(','));
  for (const row of table.rows) {
    lines.push(row.map((cell, i) => csvEscape(cellToCsv(cell, table.columns[i]?.type))).join(','));
  }
  if (table.footer !== undefined && table.footer.length > 0) {
    lines.push(`# ${table.footer.trim().replace(/^\*|\*$/g, '')}`);
  }
  return lines;
}

export function formatAsCsv(result: StructuredResult): string {
  const lines: string[] = [];
  // Every emitted line is flattened LAST, after quoting: a quoted multi-line
  // cell is valid CSV but still starts a new physical line, which a reader
  // that splits on lines (or a model) takes as a new record.
  const emit = (line: string): void => { lines.push(toSingleLine(line)); };
  if (result.coverage !== undefined) {
    emit(`# ${dataCoverageBanner(result.coverage).replace(/^\*|\*$/g, '')}`);
  }
  const currencyLine = standaloneCurrencyNote(result);
  if (currencyLine !== null) emit(`# ${currencyLine}`);
  emit(`# ${result.title}`);
  if (result.meta !== undefined) {
    for (const field of result.meta) {
      emit(`# ${field.label}: ${formatCell(field.value, field.type, currencyOf(result))}`);
    }
  }
  if (result.notes !== undefined) {
    for (const note of result.notes) emit(`# ${note}`);
  }
  if (result.tables !== undefined) {
    for (let ti = 0; ti < result.tables.length; ti++) {
      const table = result.tables[ti];
      if (table === undefined) continue;
      if (ti > 0) lines.push('');
      // Per-line push, not push(...spread): spread passes every line as an
      // argument and throws RangeError past V8's max argument count (~65k).
      // run_sql is now capped at 500 rows, but this formatter is shared and
      // must not depend on any one tool's cap.
      for (const line of tableToCsvLines(table)) emit(line);
    }
  }
  return lines.join('\n');
}

export function formatResult(result: StructuredResult, format: ResponseFormat): string {
  switch (format) {
    case 'markdown': return formatAsMarkdown(result);
    case 'json': return formatAsJson(result);
    case 'csv': return formatAsCsv(result);
  }
}
