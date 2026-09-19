import { Prisma } from '@prisma/client';

import type { ColumnKind, DatasetValue } from './dataset.types';

const EMPTY = '-';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const NUM_FMT: Partial<Record<ColumnKind, string>> = {
  money: '₱#,##0.00',
  number: '#,##0.##',
  percent: '0.0%',
  date: 'yyyy-mm-dd',
};

export function toNumber(value: Prisma.Decimal | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return value instanceof Prisma.Decimal ? value.toNumber() : value;
}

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
      return value instanceof Date
        ? `${MONTHS[value.getUTCMonth()]} ${value.getUTCDate()}, ${value.getUTCFullYear()}`
        : String(value);

    case 'text':
      return String(value);
  }
}

export function numberFormatFor(kind: ColumnKind): string | undefined {
  return NUM_FMT[kind];
}

export function alignmentFor(kind: ColumnKind): 'left' | 'right' {
  return kind === 'text' || kind === 'date' ? 'left' : 'right';
}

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
