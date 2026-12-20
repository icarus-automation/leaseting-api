import { Prisma } from '@prisma/client';

/**
 * Swaps a bill's confirmed payments for what they add up to. Select the payments
 * with CONFIRMED_PAYMENT_AMOUNT_SELECT, so voided ones never count.
 */
export function withPaidAmount<T extends { payments: readonly { amount: Prisma.Decimal }[] }>(
  bill: T,
): Omit<T, 'payments'> & { paidAmount: Prisma.Decimal } {
  const { payments, ...rest } = bill;
  return { ...rest, paidAmount: payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0)) };
}
