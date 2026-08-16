import { formatValue } from './dataset-format.util';
import type { DatasetColumn, DatasetResult } from './dataset.types';

/** Long enough for a name or a memo, short enough that 25 rows stay cheap. */
const MAX_CELL_CHARS = 44;
const SEPARATOR = ' | ';

/**
 * Retrieved rows as plain text for the chat call.
 *
 * A pipe-delimited table rather than JSON: it costs roughly half the tokens for
 * the same rows, and the model is being asked to read values out of it, not to
 * parse it into anything.
 */
export function buildDigest(result: DatasetResult): string {
  const columns = pickColumns(result);
  const header = `${result.dataset.title} — ${describeCount(result)}`;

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

/**
 * Sums for money columns, computed here rather than left to the model.
 *
 * Asking a language model to add up 25 pesos figures is asking for a number
 * that looks right and is not. Giving it the total means it never has to.
 */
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
  return `Totals${qualifier} — ${parts.join(', ')}`;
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
