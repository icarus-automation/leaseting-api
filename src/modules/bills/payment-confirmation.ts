import { ConflictException } from '@nestjs/common';
import { BillStatus, Prisma } from '@prisma/client';

import { type DepositActor, holdDepositPayment } from '../deposits/deposit-ledger';
import { allocateAcknowledgementNo } from './acknowledgement-number';
import { CANCELLED_BILL_REFUSAL } from './bill-cancellation';
import { emailPaymentReceipt } from './payment-email';
import {
  lockBill,
  PAYMENT_DESTINATION_INCLUDE,
  recomputeBillSettlement,
  sumConfirmedPayments,
  type PaymentWithDestination,
} from './payments.service';

/**
 * Confirming money against a bill. Every path that records a payment (a staff payment, an
 * approved proof, a deposit applied to a bill, a move-in payment) goes through
 * {@link confirmPayment}, which runs the steps in the order money state depends on:
 *
 * 1. Lock the bill row, so payments, voids and bill edits on it queue behind each other.
 * 2. Replay a payment already recorded under the same idempotency key, writing nothing.
 * 3. The path's own checks, which must see the locked bill, and the payment it records.
 * 4. Refuse a cancelled bill, and an amount over what the bill still owes.
 * 5. Allocate the acknowledgement number and insert the payment.
 * 6. Recompute the bill's settlement: PAID or UNPAID, its parking pass month, overdue notices.
 * 7. Hold a deposit bill's payment on the lease's deposit ledger (bill, then ledger: the lock order).
 * 8. Queue the acknowledgement receipt, which is sent only once the transaction commits.
 *
 * Audit events and the path's own writes, such as approving a submission or posting a deposit
 * application, stay with the caller, after this returns, in the same transaction.
 */

export const IDEMPOTENCY_KEY_ON_OTHER_BILL = 'This Idempotency-Key was already used on a different bill.';

/** The payment a path records. The bill, organization, acknowledgement number and idempotency key are set here. */
export type PaymentDraft = Omit<
  Prisma.PaymentUncheckedCreateInput,
  'organizationId' | 'billId' | 'acknowledgementNo' | 'idempotencyKey' | 'amount'
> & { amount: Prisma.Decimal };

export interface PaymentConfirmation {
  organizationId: string;
  billId: string;
  /**
   * Runs under the bill's lock, before the balance check: the path's own refusals (a proof
   * awaiting review, a submission no longer pending) and the payment to record, read from
   * rows the lock now holds still. Throw to refuse; nothing has been written yet.
   */
  prepare: () => PaymentDraft | Promise<PaymentDraft>;
  /** A retried request: the payment already recorded under this key is returned, and nothing is written. */
  idempotencyKey?: string | null;
  /** The refusal when the amount is more than the bill still owes. */
  overBalanceMessage?: (balance: Prisma.Decimal) => string;
  /** Who a deposit bill's hold on the lease ledger is recorded by. */
  depositActor?: DepositActor | null;
}

export interface PaymentConfirmationResult {
  payment: PaymentWithDestination;
  /** True when an earlier payment under the same idempotency key was returned instead. */
  replayed: boolean;
}

/** Records one confirmed payment on a bill, inside the caller's transaction. */
export async function confirmPayment(
  tx: Prisma.TransactionClient,
  confirmation: PaymentConfirmation,
): Promise<PaymentConfirmationResult> {
  const { organizationId, billId, idempotencyKey = null } = confirmation;
  await lockBill(tx, billId);
  const replay = await findReplay(tx, organizationId, billId, idempotencyKey);
  if (replay) return { payment: replay, replayed: true };

  const draft = await confirmation.prepare();
  await assertWithinBalance(tx, billId, draft.amount, confirmation.overBalanceMessage ?? exceedsBalanceMessage);

  const payment = await tx.payment.create({
    data: {
      ...draft,
      organizationId,
      billId,
      acknowledgementNo: await allocateAcknowledgementNo(tx, organizationId),
      idempotencyKey,
    },
    include: PAYMENT_DESTINATION_INCLUDE,
  });
  await recomputeBillSettlement(tx, billId);
  await holdDepositPayment(tx, payment, confirmation.depositActor ?? null);
  await emailPaymentReceipt(tx, organizationId, payment);
  return { payment, replayed: false };
}

async function findReplay(
  tx: Prisma.TransactionClient,
  organizationId: string,
  billId: string,
  idempotencyKey: string | null,
): Promise<PaymentWithDestination | null> {
  if (!idempotencyKey) return null;
  const replay = await tx.payment.findFirst({
    where: { organizationId, idempotencyKey },
    include: PAYMENT_DESTINATION_INCLUDE,
  });
  if (replay && replay.billId !== billId) throw new ConflictException(IDEMPOTENCY_KEY_ON_OTHER_BILL);
  return replay;
}

/** Read under the bill's lock: a cancelled bill takes no payment, and no payment takes it past its amount. */
async function assertWithinBalance(
  tx: Prisma.TransactionClient,
  billId: string,
  amount: Prisma.Decimal,
  overBalanceMessage: (balance: Prisma.Decimal) => string,
): Promise<void> {
  const bill = await tx.bill.findFirstOrThrow({ where: { id: billId }, select: { amount: true, status: true } });
  if (bill.status === BillStatus.CANCELLED) throw new ConflictException(CANCELLED_BILL_REFUSAL);
  const balance = bill.amount.minus(await sumConfirmedPayments(tx, billId));
  if (amount.greaterThan(balance)) throw new ConflictException(overBalanceMessage(balance));
}

function exceedsBalanceMessage(balance: Prisma.Decimal): string {
  return `Payment exceeds the remaining balance of ${balance.toFixed(2)}`;
}
