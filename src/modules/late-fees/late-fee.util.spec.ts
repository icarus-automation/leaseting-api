import { LateFeeBasis, Prisma } from '@prisma/client';

import { lateFeeFor, remainingBalance } from './late-fee.util';

describe('remainingBalance', () => {
  it('subtracts confirmed payments from face value', () => {
    const balance = remainingBalance({
      amount: new Prisma.Decimal('12000.00'),
      payments: [{ amount: new Prisma.Decimal('4000.00') }, { amount: new Prisma.Decimal('500.50') }],
    });
    expect(balance.toFixed(2)).toBe('7499.50');
  });

  it('floors an overpayment at zero', () => {
    const balance = remainingBalance({
      amount: new Prisma.Decimal('100.00'),
      payments: [{ amount: new Prisma.Decimal('150.00') }],
    });
    expect(balance.toFixed(2)).toBe('0.00');
  });
});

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
