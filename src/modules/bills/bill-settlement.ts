import { BillStatus, BillType, KitEventStatus, Payment, Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { rentOverdueKey } from '../kit/rules/kit-event.util';
import { overdueBillFilter } from '../leases/lease-filters.util';
import { reopenParkingPassBill, settleParkingPassBill } from '../parking-passes/parking-pass-billing';
import {
  PAYMENT_DESTINATION_SUMMARY_SELECT,
  type PaymentDestinationSummary,
} from '../payment-destinations/payment-destinations.service';
import { CONFIRMED_PAYMENT_WHERE } from './confirmed-payment.const';

/**
 * The bill-row steps every money path shares, inside its transaction: the lock, the confirmed
 * sum read under it, and the settlement that follows a change in payments or amount. Both
 * payment-confirmation.ts and payments.service.ts build on these, so neither imports the other.
 */

/** Include on any payment read that is turned into a PaymentResponse. */
export const PAYMENT_DESTINATION_INCLUDE = {
  destination: { select: PAYMENT_DESTINATION_SUMMARY_SELECT },
} as const;

export type PaymentWithDestination = Payment & { destination?: PaymentDestinationSummary | null };

export async function lockBill(tx: Prisma.TransactionClient, billId: string): Promise<void> {
  // ids are TEXT (Prisma String @default(uuid())), not Postgres uuid.
  await tx.$executeRaw`SELECT 1 FROM bills WHERE id = ${billId} FOR UPDATE`;
}

/** Summed in SQL, so under the bill's lock it counts every confirmed payment committed before it. */
export async function sumConfirmedPayments(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<Prisma.Decimal> {
  const { _sum } = await tx.payment.aggregate({
    where: { billId, ...CONFIRMED_PAYMENT_WHERE },
    _sum: { amount: true },
  });
  return _sum.amount ?? new Prisma.Decimal(0);
}

export async function retireOverdueNotice(
  tx: Prisma.TransactionClient,
  residentId: string,
  settledBillId: string,
): Promise<void> {
  const stillOverdue = await tx.bill.count({
    where: {
      ...overdueBillFilter(dateOnlyToday()),
      type: BillType.RENT,
      id: { not: settledBillId },
      residentId,
    },
  });
  if (stillOverdue > 0) return;

  await tx.kitEvent.updateMany({
    where: { dedupeKey: rentOverdueKey(residentId), status: KitEventStatus.ACTIVE },
    data: { status: KitEventStatus.RESOLVED, resolvedAt: new Date() },
  });
}

/**
 * Run under the bill's lock whenever its confirmed payments or amount change: every new
 * payment (through `confirmPayment` in payment-confirmation.ts), a void, and a bill amount
 * edit. So a PARKING_PASS bill extends its pass when it becomes paid and takes that month
 * back when a void reopens it.
 */
export async function recomputeBillSettlement(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<void> {
  const bill = await tx.bill.findFirstOrThrow({ where: { id: billId } });
  // Never reopened or settled: a cancelled bill has no payments and owes nothing.
  if (bill.status === BillStatus.CANCELLED) return;
  const paid = await sumConfirmedPayments(tx, billId);
  if (paid.gte(bill.amount)) {
    if (bill.status !== BillStatus.PAID) {
      await tx.bill.update({
        where: { id: billId },
        data: { status: BillStatus.PAID, paidAt: new Date() },
      });
      await settleParkingPassBill(tx, bill);
    }
    await retireOverdueNotice(tx, bill.residentId, billId);
    return;
  }

  if (bill.status === BillStatus.PAID) {
    await tx.bill.update({
      where: { id: billId },
      data: { status: BillStatus.UNPAID, paidAt: null },
    });
    await reopenParkingPassBill(tx, bill);
  }
}
