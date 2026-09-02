import { Prisma } from '@prisma/client';

import {
  alignmentFor,
  formatValue,
  nativeValue,
  numberFormatFor,
  toNumber,
} from './dataset-format.util';

describe('formatValue', () => {
  it('writes money in pesos with both decimals', () => {
    expect(formatValue(12500, 'money')).toBe('₱12,500.00');
  });

  it('keeps a negative balance signed rather than dropping it', () => {
    expect(formatValue(-1200.5, 'money')).toBe('₱-1,200.50');
  });

  it('writes a count without forcing decimals onto it', () => {
    expect(formatValue(42, 'number')).toBe('42');
  });

  it('scales a ratio into a percentage', () => {
    expect(formatValue(0.925, 'percent')).toBe('92.5%');
  });

  it('reads a date-only column in UTC, so the day never shifts', () => {
    expect(formatValue(new Date('2026-07-05T00:00:00.000Z'), 'date')).toBe('Jul 5, 2026');
  });

  it('marks nothing-recorded rather than leaving a cell that looks forgotten', () => {
    expect(formatValue(null, 'money')).toBe('-');
    expect(formatValue('', 'text')).toBe('-');
  });
});

describe('nativeValue', () => {
  it('hands a spreadsheet the number, not the rendering of it', () => {
    expect(nativeValue(12500, 'money')).toBe(12500);
  });

  it('hands over a real date so the column sorts chronologically', () => {
    const date = new Date('2026-07-05T00:00:00.000Z');
    expect(nativeValue(date, 'date')).toBe(date);
  });

  it('leaves text as text', () => {
    expect(nativeValue('Maria Santos', 'text')).toBeNull();
  });

  it('refuses a figure that is not one, so no cell is silently wrong', () => {
    expect(nativeValue('n/a', 'money')).toBeNull();
    expect(nativeValue(Number.NaN, 'number')).toBeNull();
  });
});

describe('column presentation', () => {
  it('right-aligns figures and left-aligns everything read as words', () => {
    expect(alignmentFor('money')).toBe('right');
    expect(alignmentFor('percent')).toBe('right');
    expect(alignmentFor('text')).toBe('left');
    // A date is a fixed width; pulling it right only separates it from its row.
    expect(alignmentFor('date')).toBe('left');
  });

  it('gives Excel a format for every kind it can hold natively', () => {
    expect(numberFormatFor('money')).toBe('₱#,##0.00');
    expect(numberFormatFor('date')).toBe('yyyy-mm-dd');
    expect(numberFormatFor('text')).toBeUndefined();
  });
});

describe('toNumber', () => {
  it('converts a Decimal without losing the centavos', () => {
    expect(toNumber(new Prisma.Decimal('12500.75'))).toBe(12500.75);
  });

  it('passes null through rather than turning it into zero', () => {
    expect(toNumber(null)).toBeNull();
    expect(toNumber(undefined)).toBeNull();
  });
});
