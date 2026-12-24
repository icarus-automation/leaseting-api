import { Prisma } from '@prisma/client';

import { billBalance, remainingBalance, totalBalance, withPaidAmount } from './bill-balance';

const decimal = (value: string | number) => new Prisma.Decimal(value);

describe('billBalance', () => {
  it('returns what was paid and what is left', () => {
    const { paid, balance } = billBalance({
      amount: decimal('10000.00'),
      payments: [{ amount: decimal('6000.00') }],
    });
    expect(paid.toFixed(2)).toBe('6000.00');
    expect(balance.toFixed(2)).toBe('4000.00');
  });

  it('owes the full amount when nothing is paid', () => {
    const { paid, balance } = billBalance({ amount: decimal('1500.50'), payments: [] });
    expect(paid.toFixed(2)).toBe('0.00');
    expect(balance.toFixed(2)).toBe('1500.50');
  });

  it('keeps the full paid sum on an overpaid bill but floors the balance at zero', () => {
    const { paid, balance } = billBalance({ amount: decimal(100), payments: [{ amount: decimal(150) }] });
    expect(paid.toFixed(2)).toBe('150.00');
    expect(balance.toFixed(2)).toBe('0.00');
  });
});

describe('remainingBalance', () => {
  it('subtracts confirmed payments from face value', () => {
    const balance = remainingBalance({
      amount: decimal('12000.00'),
      payments: [{ amount: decimal('4000.00') }, { amount: decimal('500.50') }],
    });
    expect(balance.toFixed(2)).toBe('7499.50');
  });

  it('floors an overpayment at zero', () => {
    const balance = remainingBalance({
      amount: decimal('100.00'),
      payments: [{ amount: decimal('150.00') }],
    });
    expect(balance.toFixed(2)).toBe('0.00');
  });
});

describe('totalBalance', () => {
  it('adds what each bill still owes', () => {
    const total = totalBalance([
      { amount: decimal('10000.00'), payments: [{ amount: decimal('6000.00') }] },
      { amount: decimal('20.00'), payments: [] },
    ]);
    expect(total.toFixed(2)).toBe('4020.00');
  });

  it('never lets an overpaid bill offset another', () => {
    const total = totalBalance([
      { amount: decimal(100), payments: [{ amount: decimal(150) }] },
      { amount: decimal(80), payments: [] },
    ]);
    expect(total.toFixed(2)).toBe('80.00');
  });

  it('is zero for no bills', () => {
    expect(totalBalance([]).toFixed(2)).toBe('0.00');
  });
});

describe('withPaidAmount', () => {
  it('swaps the payments for their sum and keeps the rest of the bill', () => {
    const bill = { id: 'bill-1', amount: decimal(500), payments: [{ amount: decimal(120) }, { amount: decimal(80) }] };
    const result = withPaidAmount(bill);
    expect(result).toEqual({ id: 'bill-1', amount: decimal(500), paidAmount: decimal(200) });
    expect(result).not.toHaveProperty('payments');
  });
});
