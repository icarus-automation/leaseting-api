import { randomUUID } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import { DepositTransaction, DepositTransactionType, Prisma } from '@prisma/client';

/**
 * A lease's deposit ledger: refundable deposits are a liability the lease holds, never
 * revenue. Every write goes through {@link postDepositTransaction}, which locks the
 * ledger row, so two refunds or a refund and a void can never both spend the same funds.
 * Callers that also lock a bill lock it first (bill, then ledger), as payments do.
 */

/** Who recorded a transaction, as stored on the row. */
export interface DepositActor {
  userId: string | null;
  name: string | null;
}

/** The person behind a request, from its audit actor or, failing that, its user id. */
export function toDepositActor(actor: { id: string; name: string } | null, userId: string | null = null): DepositActor {
  return { userId: actor?.id ?? userId, name: actor?.name ?? null };
}

export interface DepositPosting {
  organizationId: string;
  leaseId: string;
  type: DepositTransactionType;
  amount: Prisma.Decimal;
  occurredOn: Date;
  note?: string | null;
  referenceNo?: string | null;
  /** HOLD and APPLY_TO_BILL: the payment behind it. */
  paymentId?: string | null;
  /** HOLD and APPLY_TO_BILL: the deposit bill, or the bill it paid. */
  billId?: string | null;
  /** REVERSAL only: the transaction it undoes. */
  reversed?: { id: string; type: DepositTransactionType } | null;
  actor?: DepositActor | null;
}

export interface DepositPostingResult {
  transaction: DepositTransaction;
  heldBalance: Prisma.Decimal;
}

/**
 * What a transaction does to the held balance: a hold adds, a refund or an application
 * takes away, and a reversal does the opposite of the transaction it reverses.
 */
export function depositEffect(
  type: DepositTransactionType,
  amount: Prisma.Decimal,
  reversedType: DepositTransactionType | null = null,
): Prisma.Decimal {
  switch (type) {
    case DepositTransactionType.HOLD:
      return amount;
    case DepositTransactionType.REFUND:
    case DepositTransactionType.APPLY_TO_BILL:
      return amount.negated();
    case DepositTransactionType.REVERSAL:
      if (!reversedType) throw new Error('A deposit reversal must name the transaction it reverses');
      return depositEffect(reversedType, amount).negated();
  }
}

export interface DepositTotals {
  /** Held from deposit payments, less holds reversed by a void. */
  held: Prisma.Decimal;
  refunded: Prisma.Decimal;
  /** Applied to bills, less applications reversed by a void. */
  applied: Prisma.Decimal;
  /** held − refunded − applied. */
  balance: Prisma.Decimal;
}

/** Totals of a ledger's transactions. A reversal nets against the type it reverses. */
export function depositTotals(
  transactions: readonly { type: DepositTransactionType; amount: Prisma.Decimal; reversedType: DepositTransactionType | null }[],
): DepositTotals {
  const zero = new Prisma.Decimal(0);
  const totals = { held: zero, refunded: zero, applied: zero };
  for (const row of transactions) {
    const kind = row.type === DepositTransactionType.REVERSAL ? row.reversedType : row.type;
    const signed = row.type === DepositTransactionType.REVERSAL ? row.amount.negated() : row.amount;
    if (kind === DepositTransactionType.HOLD) totals.held = totals.held.plus(signed);
    else if (kind === DepositTransactionType.REFUND) totals.refunded = totals.refunded.plus(signed);
    else if (kind === DepositTransactionType.APPLY_TO_BILL) totals.applied = totals.applied.plus(signed);
  }
  return { ...totals, balance: totals.held.minus(totals.refunded).minus(totals.applied) };
}

/** Where a lease stood on a date, as deposit screens and Kit show it. */
export type DepositLeaseStatus = 'UPCOMING' | 'ACTIVE' | 'ENDED' | 'TERMINATED';

/** Ended and terminated leases still owe their deposit until it is refunded or applied. */
export function leaseStatusOn(
  lease: { startDate: Date; endDate: Date; terminatedAt: Date | null },
  asOf: Date,
): DepositLeaseStatus {
  if (lease.terminatedAt && isoDay(lease.terminatedAt) <= isoDay(asOf)) return 'TERMINATED';
  if (lease.endDate < asOf) return 'ENDED';
  if (lease.startDate > asOf) return 'UPCOMING';
  return 'ACTIVE';
}

function isoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** Opens the lease's ledger on first use and locks it for the rest of the transaction. */
async function lockLedger(
  tx: Prisma.TransactionClient,
  organizationId: string,
  leaseId: string,
): Promise<{ id: string; heldBalance: Prisma.Decimal }> {
  // ids are TEXT (Prisma String @default(uuid())), not Postgres uuid.
  await tx.$executeRaw`
    INSERT INTO deposit_ledgers (id, held_balance, created_at, updated_at, organization_id, lease_id)
    VALUES (${randomUUID()}, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ${organizationId}, ${leaseId})
    ON CONFLICT (lease_id) DO NOTHING`;
  const rows = await tx.$queryRaw<{ id: string; held_balance: Prisma.Decimal }[]>`
    SELECT id, held_balance FROM deposit_ledgers WHERE lease_id = ${leaseId} FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new Error(`Deposit ledger for lease ${leaseId} could not be opened`);
  return { id: row.id, heldBalance: new Prisma.Decimal(row.held_balance) };
}

/**
 * Records one deposit transaction and moves the lease's held balance by its effect.
 * Refuses, with nothing written, a transaction that would take the balance below zero.
 */
export async function postDepositTransaction(
  tx: Prisma.TransactionClient,
  posting: DepositPosting,
  overdrawnMessage: (heldBalance: Prisma.Decimal) => string = defaultOverdrawnMessage,
): Promise<DepositPostingResult> {
  const ledger = await lockLedger(tx, posting.organizationId, posting.leaseId);
  const heldBalance = ledger.heldBalance.plus(depositEffect(posting.type, posting.amount, posting.reversed?.type));
  if (heldBalance.lessThan(0)) throw new ConflictException(overdrawnMessage(ledger.heldBalance));

  await tx.depositLedger.update({ where: { id: ledger.id }, data: { heldBalance } });
  const transaction = await tx.depositTransaction.create({
    data: {
      organizationId: posting.organizationId,
      ledgerId: ledger.id,
      type: posting.type,
      amount: posting.amount,
      occurredOn: posting.occurredOn,
      note: posting.note?.trim() || null,
      referenceNo: posting.referenceNo?.trim() || null,
      paymentId: posting.paymentId ?? null,
      billId: posting.billId ?? null,
      reversedTransactionId: posting.reversed?.id ?? null,
      createdByUserId: posting.actor?.userId ?? null,
      createdByName: posting.actor?.name ?? null,
    },
  });
  return { transaction, heldBalance };
}

function defaultOverdrawnMessage(heldBalance: Prisma.Decimal): string {
  return `This lease holds only ${heldBalance.toFixed(2)} in deposits.`;
}

/** A confirmed payment, as the deposit hooks read it. */
export interface ConfirmedPayment {
  id: string;
  organizationId: string;
  billId: string;
  amount: Prisma.Decimal;
  paidOn: Date;
  acknowledgementNo: string;
}

/**
 * Step 7 of `confirmPayment` (bills/payment-confirmation.ts), which every new payment goes
 * through. A payment on a lease's deposit bill is held on that lease's ledger; any other
 * payment is left as is.
 */
export async function holdDepositPayment(
  tx: Prisma.TransactionClient,
  payment: ConfirmedPayment,
  actor: DepositActor | null = null,
): Promise<void> {
  const bill = await tx.bill.findFirst({
    where: { id: payment.billId },
    select: { isDeposit: true, leaseId: true },
  });
  if (!bill?.isDeposit || !bill.leaseId) return;
  await postDepositTransaction(tx, {
    organizationId: payment.organizationId,
    leaseId: bill.leaseId,
    type: DepositTransactionType.HOLD,
    amount: payment.amount,
    occurredOn: payment.paidOn,
    referenceNo: payment.acknowledgementNo,
    paymentId: payment.id,
    billId: payment.billId,
    actor,
  });
}

/**
 * Call when a payment is voided. Undoes what the payment did to a deposit ledger: a
 * voided deposit payment stops being held, and a voided deposit application returns its
 * funds to the ledger. A deposit already refunded or applied cannot be un-held, so that
 * void is refused.
 */
export async function reverseDepositPayment(
  tx: Prisma.TransactionClient,
  paymentId: string,
  voided: { on: Date; reason: string; actor: DepositActor | null },
): Promise<void> {
  const original = await tx.depositTransaction.findUnique({
    where: { paymentId },
    select: {
      id: true,
      type: true,
      amount: true,
      organizationId: true,
      ledger: { select: { leaseId: true } },
      reversal: { select: { id: true } },
    },
  });
  if (!original || original.reversal) return;
  await postDepositTransaction(
    tx,
    {
      organizationId: original.organizationId,
      leaseId: original.ledger.leaseId,
      type: DepositTransactionType.REVERSAL,
      amount: original.amount,
      occurredOn: voided.on,
      note: voided.reason,
      reversed: { id: original.id, type: original.type },
      actor: voided.actor,
    },
    (heldBalance) =>
      `Part of this deposit was already refunded or applied, so its payment can't be voided. ` +
      `The lease holds ${heldBalance.toFixed(2)} of it now. Void the applied payments first, or record the correction another way.`,
  );
}
