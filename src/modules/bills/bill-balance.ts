import { Prisma } from '@prisma/client';

const ZERO = new Prisma.Decimal(0);

/**
 * A bill as its balance needs it: the amount and its confirmed payments. Select the payments
 * with CONFIRMED_PAYMENT_AMOUNT_SELECT (or filter `voidedAt === null` first), so voided ones
 * never count. `payments` is required, so a read that forgets them stops compiling.
 */
export interface BillWithPayments {
  amount: Prisma.Decimal;
  payments: readonly { amount: Prisma.Decimal }[];
}

export interface BillBalance {
  /** What the confirmed payments add up to. */
  paid: Prisma.Decimal;
  /** What the bill still owes: its amount less `paid`, never below zero. */
  balance: Prisma.Decimal;
}

/**
 * The one place a bill's balance is worked out from its loaded payments. Under the bill's
 * lock, money paths read the sum in SQL instead (`sumConfirmedPayments` in bill-settlement.ts),
 * and reports over many bills work the same balance out in Postgres (`reports/*.query.ts`).
 */
export function billBalance(bill: BillWithPayments): BillBalance {
  const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), ZERO);
  return { paid, balance: Prisma.Decimal.max(bill.amount.minus(paid), ZERO) };
}

/** What a bill still owes after its confirmed payments, never below zero. */
export function remainingBalance(bill: BillWithPayments): Prisma.Decimal {
  return billBalance(bill).balance;
}

/** What several bills still owe together. Each is floored first, so an overpaid bill never offsets another. */
export function totalBalance(bills: readonly BillWithPayments[]): Prisma.Decimal {
  return bills.reduce((total, bill) => total.plus(billBalance(bill).balance), ZERO);
}

/** Swaps a bill's confirmed payments for what they add up to. */
export function withPaidAmount<T extends BillWithPayments>(
  bill: T,
): Omit<T, 'payments'> & { paidAmount: Prisma.Decimal } {
  const { payments: _payments, ...rest } = bill;
  return { ...rest, paidAmount: billBalance(bill).paid };
}
