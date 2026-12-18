import { formatValue } from './dataset-format.util';
import type { DatasetColumn, DatasetResult } from './dataset.types';

const MAX_CELL_CHARS = 44;
const SEPARATOR = ' | ';

export interface DigestOptions {
  /**
   * Every column, not just the dataset's defaults: what a tool hands the model,
   * so it can answer about status, property or dates without another read.
   */
  allColumns?: boolean;
}

export function buildDigest(result: DatasetResult, options: DigestOptions = {}): string {
  const columns = options.allColumns ? [...result.dataset.columns] : pickColumns(result);
  const header = `${result.dataset.title}: ${describeCount(result)}`;

  if (result.rows.length === 0) {
    return `${header}\n(no rows matched)`;
  }

  const lines = [
    header,
    columns.map((column) => column.header).join(SEPARATOR),
    ...result.rows.map((row) =>
      columns.map((column) => clip(formatValue(row[column.id] ?? null, column.kind))).join(SEPARATOR),
    ),
  ];

  const totals = totalsLine(result, columns);
  if (totals) lines.push(totals);
  return lines.join('\n');
}

function totalsLine(result: DatasetResult, columns: DatasetColumn[]): string | null {
  const money = columns.filter((column) => column.kind === 'money');
  if (money.length === 0) return null;

  const parts = money.map((column) => {
    const sum = result.rows.reduce((total, row) => {
      const value = row[column.id];
      return total + (typeof value === 'number' ? value : 0);
    }, 0);
    return `${column.header}: ${formatValue(sum, 'money')}`;
  });

  const qualifier = result.truncated ? ' (of the rows shown only)' : '';
  return `Totals${qualifier}: ${parts.join(', ')}`;
}

function pickColumns(result: DatasetResult): DatasetColumn[] {
  const wanted = new Set(result.dataset.defaultColumns);
  return result.dataset.columns.filter((column) => wanted.has(column.id));
}

function describeCount(result: DatasetResult): string {
  const count = result.rows.length;
  const noun = count === 1 ? 'row' : 'rows';
  return result.truncated
    ? `first ${count} ${noun}, more were left out`
    : `${count} ${noun}, this is all of them`;
}

function clip(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length <= MAX_CELL_CHARS ? flat : `${flat.slice(0, MAX_CELL_CHARS - 1)}…`;
}
