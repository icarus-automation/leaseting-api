import {
  alignmentFor,
  formatValue,
  nativeValue,
  numberFormatFor,
} from '../data/dataset-format.util';
import type { DatasetColumn, DatasetResult } from '../data/dataset.types';
import type { TableBlock } from './document-spec';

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
  emphasizeLastRow: boolean;
  scope?: string;
}

const NUMERIC_CELL = /^[\s(]*[₱$P]?\s*-?[\d,]+(?:\.\d+)?\s*%?\)?$|^[-–—]$/;

const MIN_ROWS_FOR_TOTALS = 2;

const TOTALS_LABEL = 'Total';

export function fromTableBlock(block: TableBlock): RenderTable {
  const numeric = numericColumns(block);

  return {
    caption: block.caption,
    columns: block.columns,
    emphasizeLastRow: block.emphasizeLastRow,
    rows: block.rows.map((row) =>
      row.map((text, index) => {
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

export interface DatasetTableOptions {
  caption?: string;
  allColumns?: boolean;
}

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

function totalsRow(result: DatasetResult, columns: DatasetColumn[]): RenderCell[] | null {
  const hasMoney = columns.some((column) => column.kind === 'money');
  if (!hasMoney || result.rows.length < MIN_ROWS_FOR_TOTALS) return null;

  return columns.map((column, index) => {
    if (column.kind !== 'money') {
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

export function parseNumericCell(raw: string): ParsedNumber | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const parenthesised = /^\((.*)\)$/.exec(trimmed);
  const unwrapped = parenthesised ? parenthesised[1].trim() : trimmed;

  const isPercent = unwrapped.endsWith('%');
  const withoutPercent = isPercent ? unwrapped.slice(0, -1).trim() : unwrapped;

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
