import { formatValue } from '../data/dataset-format.util';
import type { DatasetColumn, DatasetRow } from '../data/dataset.types';

/** Columns whose value names the record a row is about, as a reply would write it. */
const NAME_COLUMNS = ['residentName', 'holderName', 'name', 'plateNumber', 'plate'] as const;
const MIN_NAME_LENGTH = 3;
const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
const CENTS = 100;

/**
 * The rows a written reply draws on. A row counts when the reply names it (a
 * tenant, a pass holder, a plate, a property, or "Unit 4B"). When several rows
 * share that name, only those whose amount or date the reply also states
 * count, or all of them when it states their total or none of their details.
 */
export function rowsUsedByReply(
  reply: string,
  rows: readonly DatasetRow[],
  columns: readonly DatasetColumn[],
): DatasetRow[] {
  const text = comparable(reply);
  const numbers = numbersIn(reply);
  const groups = new Map<string, DatasetRow[]>();

  for (const row of rows) {
    const name = namedIn(row, text);
    if (name) groups.set(name, [...(groups.get(name) ?? []), row]);
  }

  const used = new Set<DatasetRow>();
  for (const group of groups.values()) {
    const detailed = group.filter((row) => statesDetail(row, columns, text, numbers));
    const pick = group.length === 1 || detailed.length === 0 || statesTotal(group, columns, numbers) ? group : detailed;
    for (const row of pick) used.add(row);
  }
  return rows.filter((row) => used.has(row));
}

/** Whether the reply names this person, whatever is around it. */
export function namesPerson(reply: string, name: string): boolean {
  return containsWhole(comparable(reply), comparable(name));
}

/** The first name the reply gives this row by, so rows sharing it group together. */
function namedIn(row: DatasetRow, text: string): string | null {
  for (const column of NAME_COLUMNS) {
    const value = row[column];
    if (typeof value !== 'string' || value.trim().length < MIN_NAME_LENGTH) continue;
    const name = comparable(value);
    if (containsWhole(text, name)) return name;
  }
  const unitNo = row.unitNo;
  if (typeof unitNo !== 'string' || !unitNo.trim()) return null;
  // Unit numbers run on with dashes ("4B-1"), so a dash ends no unit number.
  const unit = `unit ${comparable(unitNo)}`;
  return new RegExp(String.raw`(?<![\w])${escapeRegExp(unit)}(?![\w-])`).test(text) ? unit : null;
}

function statesDetail(row: DatasetRow, columns: readonly DatasetColumn[], text: string, numbers: Set<number>): boolean {
  return columns.some((column) => {
    const value = row[column.id];
    if (column.kind === 'money') return typeof value === 'number' && value !== 0 && numbers.has(toCents(value));
    if (column.kind === 'date') return value instanceof Date && dateForms(value).some((form) => containsWhole(text, form));
    return false;
  });
}

/** The reply gives the sum of one money column over the rows sharing a name. */
function statesTotal(group: readonly DatasetRow[], columns: readonly DatasetColumn[], numbers: Set<number>): boolean {
  return columns
    .filter((column) => column.kind === 'money')
    .some((column) => {
      const total = group.reduce((sum, row) => sum + (typeof row[column.id] === 'number' ? (row[column.id] as number) : 0), 0);
      return total !== 0 && numbers.has(toCents(total));
    });
}

/** How a reply may write a date: "Nov 16, 2026", "November 16", "16 Nov", "2026-11-16". */
function dateForms(date: Date): string[] {
  const month = MONTH_NAMES[date.getUTCMonth()];
  const short = month.slice(0, 3);
  const day = date.getUTCDate();
  return [
    comparable(formatValue(date, 'date')),
    `${month} ${day}`,
    `${short} ${day}`,
    `${day} ${month}`,
    `${day} ${short}`,
    date.toISOString().slice(0, 10),
  ];
}

/** `form` as a whole phrase: "nov 1" is not in "nov 16". */
function containsWhole(text: string, form: string): boolean {
  return new RegExp(String.raw`(?<!\w)${escapeRegExp(form)}(?!\w)`).test(text);
}

function numbersIn(reply: string): Set<number> {
  return new Set(Array.from(reply.matchAll(NUMBER), ([token]) => toCents(Number(token.replace(/,/g, '')))));
}

function toCents(value: number): number {
  return Math.round(value * CENTS);
}

/** Lowercase, without Markdown emphasis, on single spaces. */
function comparable(value: string): string {
  return value.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
