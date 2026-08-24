import {
  alignmentFor,
  formatValue,
  nativeValue,
  numberFormatFor,
} from '../data/dataset-format.util';
import type { DatasetColumn, DatasetResult } from '../data/dataset.types';
import type { TableBlock } from './document-spec';

/**
 * One table, ready for either renderer.
 *
 * Both a model-authored `table` block and a dataset land here, which is the
 * point: the PDF and the spreadsheet then style one shape, and a row from the
 * database and a row the model typed are laid out by the same code.
 *
 * `text` is what a page prints. `value` is what a spreadsheet cell actually
 * holds — the difference between a workbook you can sum and a screenshot of one.
 */
export interface RenderCell {
  text: string;
  value?: number | Date;
  numFmt?: string;
  align: 'left' | 'right';
}

export interface RenderTable {
  caption?: string;
  columns: string[];
  rows: RenderCell[][];
  /** Bolds a trailing totals row in both renderers. */
  emphasizeLastRow: boolean;
  /**
   * What this table covers, printed under it.
   *
   * Written here from the query's own record of what it filtered, never by the
   * model. A document once claimed "only tenants with a balance greater than
   * zero are included" over six rows, two of them at ₱0.00 — the model had
   * described a filter that did not exist. A sentence the query writes about
   * itself cannot be wrong in that way.
   */
  scope?: string;
}

/**
 * Cells that are really numbers: money, counts, percentages, accounting
 * negatives, and the dashes people use for "nothing here".
 */
const NUMERIC_CELL = /^[\s(]*[₱$P]?\s*-?[\d,]+(?:\.\d+)?\s*%?\)?$|^[-–—]$/;

/** Below this a totals row is noise — the reader can see both numbers. */
const MIN_ROWS_FOR_TOTALS = 2;

const TOTALS_LABEL = 'Total';

/** A model-authored table. Nothing is known about the cells but their text. */
export function fromTableBlock(block: TableBlock): RenderTable {
  const numeric = numericColumns(block);

  return {
    caption: block.caption,
    columns: block.columns,
    emphasizeLastRow: block.emphasizeLastRow,
    rows: block.rows.map((row) =>
      row.map((text, index) => {
        // Parsed per cell but aligned per column: one stray label should not
        // left-align a column of figures, and should not stop the figures
        // around it from being stored as numbers.
        const parsed = parseNumericCell(text);
        return {
          text,
          value: parsed?.value,
          numFmt: parsed?.numFmt,
          align: numeric[index] ? 'right' : 'left',
        } satisfies RenderCell;
      }),
    ),
  };
}

/** How the projection differs between a page and a workbook. */
export interface DatasetTableOptions {
  caption?: string;
  /**
   * Top the chosen columns up with every remaining one.
   *
   * Set for spreadsheets, and it is the difference between a workbook someone
   * works from and one they come back to ask for again: the model picks the
   * columns the request named, and the rest follow rather than being lost.
   * Never set for a page, where each extra column takes width from the ones
   * that were actually asked for.
   */
  allColumns?: boolean;
}

/**
 * A table built from records. Every column's type is already known, so nothing
 * is guessed: dates stay dates and money stays money all the way into the file.
 */
export function fromDataset(
  result: DatasetResult,
  columnIds: readonly string[],
  options: DatasetTableOptions = {},
): RenderTable {
  const columns = resolveColumns(result, columnIds, options.allColumns ?? false);

  const rows = result.rows.map((row) =>
    columns.map((column) => toCell(row[column.id] ?? null, column)),
  );

  const totals = totalsRow(result, columns);
  if (totals) rows.push(totals);

  return {
    caption: options.caption,
    columns: columns.map((column) => column.header),
    rows,
    emphasizeLastRow: totals !== null,
    scope: scopeLine(result),
  };
}

/**
 * The provenance line: how much is here, and what it covers.
 *
 * The count leads because it is the question a reader asks first and the one a
 * truncated list most needs answered — "22 rows, and that is all of them" is
 * a different document from "the first 500 of more".
 */
export function scopeLine(result: DatasetResult): string {
  const count = result.rows.length;
  const noun = count === 1 ? 'row' : 'rows';
  const shown = result.truncated
    ? `First ${count.toLocaleString('en-US')} ${noun}; more matched`
    : `${count.toLocaleString('en-US')} ${noun}, all of them`;

  return [shown, ...result.applied].join(' · ');
}

function toCell(value: Parameters<typeof formatValue>[0], column: DatasetColumn): RenderCell {
  const native = nativeValue(value, column.kind);
  return {
    text: formatValue(value, column.kind),
    value: native ?? undefined,
    numFmt: native === null ? undefined : numberFormatFor(column.kind),
    align: alignmentFor(column.kind),
  };
}

/**
 * The model picks columns by id; anything it invents is dropped rather than
 * rendered as an empty column, and picking none falls back to the dataset's
 * own default set.
 *
 * `allColumns` then appends everything it left out, in the dataset's own
 * order. The model's picks still lead, so the columns the request named are
 * the ones the reader sees first — the rest are there for the reader who
 * scrolls, instead of being a second request.
 */
function resolveColumns(
  result: DatasetResult,
  columnIds: readonly string[],
  allColumns: boolean,
): DatasetColumn[] {
  const byId = new Map(result.dataset.columns.map((column) => [column.id, column]));
  const requested = columnIds.map((id) => byId.get(id)).filter((column) => column !== undefined);
  const chosen =
    requested.length > 0
      ? requested
      : result.dataset.defaultColumns
          .map((id) => byId.get(id))
          .filter((column) => column !== undefined);

  if (!allColumns) return chosen;

  const seen = new Set(chosen.map((column) => column.id));
  return [...chosen, ...result.dataset.columns.filter((column) => !seen.has(column.id))];
}

/**
 * Sums every money column. Computed here rather than asked of the model: a
 * total is the line a reader trusts most and checks least.
 */
function totalsRow(result: DatasetResult, columns: DatasetColumn[]): RenderCell[] | null {
  const hasMoney = columns.some((column) => column.kind === 'money');
  if (!hasMoney || result.rows.length < MIN_ROWS_FOR_TOTALS) return null;

  return columns.map((column, index) => {
    if (column.kind !== 'money') {
      // The label goes in the first column; the rest stay blank so the row
      // cannot be misread as another record.
      const text = index === 0 ? TOTALS_LABEL : '';
      return { text, align: alignmentFor(column.kind) };
    }

    const sum = result.rows.reduce((total, row) => {
      const value = row[column.id];
      return total + (typeof value === 'number' ? value : 0);
    }, 0);
    return toCell(sum, column);
  });
}

/**
 * A column is numeric when it has values and every one of them looks like a
 * figure — one stray label is enough to keep the column left-aligned, which is
 * the safer mistake of the two.
 */
function numericColumns(block: TableBlock): boolean[] {
  return block.columns.map((_, index) => {
    const values = block.rows.map((row) => row[index]?.trim() ?? '').filter(Boolean);
    return values.length > 0 && values.every((value) => NUMERIC_CELL.test(value));
  });
}

export interface ParsedNumber {
  value: number;
  numFmt: string;
}

/**
 * Turns a rendered figure back into a real number.
 *
 * This is the entire reason a user asks for a spreadsheet instead of a PDF: a
 * column of "₱12,500.00" strings cannot be summed, sorted or charted, and a
 * workbook that can't do those things is a worse PDF. Anything that does not
 * parse cleanly stays text — a wrong number is far worse than an unaligned one.
 */
export function parseNumericCell(raw: string): ParsedNumber | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Accounting parentheses are the negative sign in every finance export.
  const parenthesised = /^\((.*)\)$/.exec(trimmed);
  const unwrapped = parenthesised ? parenthesised[1].trim() : trimmed;

  const isPercent = unwrapped.endsWith('%');
  const withoutPercent = isPercent ? unwrapped.slice(0, -1).trim() : unwrapped;

  // A bare "P" prefix only counts as a currency mark when a digit follows it,
  // so a product code like "P12A" is not mistaken for pesos.
  const currency = /^[₱$]|^P(?=[\d,.\s])/.exec(withoutPercent);
  const withoutCurrency = currency ? withoutPercent.slice(currency[0].length).trim() : withoutPercent;

  if (!/^-?\d{1,3}(?:,\d{3})*(?:\.\d+)?$|^-?\d+(?:\.\d+)?$/.test(withoutCurrency)) return null;

  const parsed = Number(withoutCurrency.replace(/,/g, ''));
  if (!Number.isFinite(parsed)) return null;

  const value = parenthesised ? -Math.abs(parsed) : parsed;
  const hasDecimals = withoutCurrency.includes('.');

  if (isPercent) return { value: value / 100, numFmt: hasDecimals ? '0.00%' : '0%' };
  if (currency) return { value, numFmt: '₱#,##0.00' };
  return { value, numFmt: hasDecimals ? '#,##0.00' : '#,##0' };
}
