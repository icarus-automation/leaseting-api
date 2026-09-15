import { LateFeeBasis, Prisma } from '@prisma/client';

export interface LateFeeTerms {
  basis: LateFeeBasis;
  fixedAmount: Prisma.Decimal | null;
  percentRate: Prisma.Decimal | null;
}

export function lateFeeFor(terms: LateFeeTerms, rentBalance: Prisma.Decimal): Prisma.Decimal | null {
  if (rentBalance.lessThanOrEqualTo(0)) return null;

  let fee: Prisma.Decimal | null = null;
  if (terms.basis === LateFeeBasis.FIXED) {
    fee = terms.fixedAmount;
  } else if (terms.percentRate != null) {
    fee = rentBalance.times(terms.percentRate).toDecimalPlaces(2);
  }

  if (fee == null || fee.lessThan(0.01)) return null;
  return fee;
}

export function remainingBalance(bill: {
  amount: Prisma.Decimal;
  payments: { amount: Prisma.Decimal }[];
}): Prisma.Decimal {
  const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
  const remaining = bill.amount.minus(paid);
  return remaining.lessThan(0) ? new Prisma.Decimal(0) : remaining;
}
