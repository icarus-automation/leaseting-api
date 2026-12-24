import { LateFeeBasis, Prisma } from '@prisma/client';

import { lateFeeFor } from './late-fee.util';

describe('lateFeeFor', () => {
  const fixed = {
    basis: LateFeeBasis.FIXED,
    fixedAmount: new Prisma.Decimal('500.00'),
    percentRate: null,
  };
  const percent = {
    basis: LateFeeBasis.PERCENT,
    fixedAmount: null,
    percentRate: new Prisma.Decimal('0.0500'),
  };

  it('returns the fixed pesos when the rent still has a balance', () => {
    expect(lateFeeFor(fixed, new Prisma.Decimal('50.00'))?.toFixed(2)).toBe('500.00');
  });

  it('charges percent of remaining balance, not face value', () => {
    expect(lateFeeFor(percent, new Prisma.Decimal('10000.00'))?.toFixed(2)).toBe('500.00');
  });

  it('rounds a percent fee to the peso with half-up', () => {
    expect(lateFeeFor(percent, new Prisma.Decimal('0.10'))?.toFixed(2)).toBe('0.01');
  });

  it('returns null when remaining balance is zero', () => {
    expect(lateFeeFor(fixed, new Prisma.Decimal('0.00'))).toBeNull();
    expect(lateFeeFor(percent, new Prisma.Decimal('0.00'))).toBeNull();
  });

  it('returns null when a percent fee rounds below one centavo', () => {
    expect(lateFeeFor(percent, new Prisma.Decimal('0.04'))).toBeNull();
  });

  it('returns null when the live amount column is missing', () => {
    expect(
      lateFeeFor({ basis: LateFeeBasis.FIXED, fixedAmount: null, percentRate: null }, new Prisma.Decimal('100')),
    ).toBeNull();
    expect(
      lateFeeFor({ basis: LateFeeBasis.PERCENT, fixedAmount: null, percentRate: null }, new Prisma.Decimal('100')),
    ).toBeNull();
  });
});
