import { Prisma } from '@prisma/client';

import type { ColumnKind, DatasetValue } from './dataset.types';

/** Nothing recorded. A blank cell reads as an oversight; this reads as a fact. */
const EMPTY = '—';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Excel number formats per kind. The peso sign is spelled out rather than left
 * to a locale: the file is opened on the reader's machine, not ours.
 */
const NUM_FMT: Partial<Record<ColumnKind, string>> = {
  money: '₱#,##0.00',
  number: '#,##0.##',
  percent: '0.0%',
  date: 'yyyy-mm-dd',
};

/** Decimal(12,2) fits a double exactly, so the conversion is lossless here. */
export function toNumber(value: Prisma.Decimal | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return value instanceof Prisma.Decimal ? value.toNumber() : value;
}

/**
 * How a value reads on a page: the PDF, the chat digest, and the fallback for
 * anything a spreadsheet cannot hold natively all come through here, so the
 * three can never describe the same row differently.
 */
export function formatValue(value: DatasetValue, kind: ColumnKind): string {
  if (value === null || value === '') return EMPTY;

  switch (kind) {
    case 'money':
      return typeof value === 'number' ? `₱${withSeparators(value, 2, 2)}` : String(value);

    case 'number':
      return typeof value === 'number' ? withSeparators(value, 0, 2) : String(value);

    case 'percent':
      return typeof value === 'number' ? `${withSeparators(value * 100, 1, 1)}%` : String(value);

    case 'date':
      // UTC throughout: `@db.Date` columns arrive as UTC midnight, and reading
      // them in Manila time would print a due date a day off in either
      // direction depending on which side of noon the server sits.
      return value instanceof Date
        ? `${MONTHS[value.getUTCMonth()]} ${value.getUTCDate()}, ${value.getUTCFullYear()}`
        : String(value);

    case 'text':
      return String(value);
  }
}

/** The Excel format for a kind, or undefined when the cell stays text. */
export function numberFormatFor(kind: ColumnKind): string | undefined {
  return NUM_FMT[kind];
}

/**
 * Figures sit right so their digits line up. Dates stay left: they are the
 * same width every time, and right-aligning them just pulls them away from the
 * name they belong to.
 */
export function alignmentFor(kind: ColumnKind): 'left' | 'right' {
  return kind === 'text' || kind === 'date' ? 'left' : 'right';
}

/**
 * The value a spreadsheet cell should actually hold.
 *
 * Returns null when the value cannot be stored natively — the caller writes the
 * formatted string instead. This is what makes a Kit workbook summable and
 * sortable rather than a screenshot of one.
 */
export function nativeValue(value: DatasetValue, kind: ColumnKind): number | Date | null {
  if (value === null) return null;
  if (kind === 'date') return value instanceof Date ? value : null;
  if (kind === 'text') return null;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function withSeparators(value: number, minDigits: number, maxDigits: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: minDigits,
    maximumFractionDigits: maxDigits,
  });
}
