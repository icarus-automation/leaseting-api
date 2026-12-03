import { DepositTransactionType, Prisma } from '@prisma/client';

import { billLabel } from '../bills/bill-type-labels.const';
import { ResidentDepositSummary, summarizeDeposits, toDay } from './deposits.service';

/** One line of a tenant's deposit history, worded for the tenant. Staff notes stay out. */
export interface PortalDepositEntry {
  id: string;
  leaseId: string;
  type: DepositTransactionType;
  /** Positive: added to what is held. Negative: paid out or used. */
  amount: string;
  occurredOn: string;
  description: string;
  referenceNo: string | null;
}

export interface PortalDepositsResponse {
  /** Held for the tenant now, across their leases. */
  totalHeld: string;
  /** Still owed on deposit bills: part of the amount due, not held yet. */
  totalPending: string;
  leases: ResidentDepositSummary[];
  /** Newest first. */
  history: PortalDepositEntry[];
}

const PORTAL_DEPOSIT_TRANSACTION_SELECT = {
  id: true,
  type: true,
  amount: true,
  occurredOn: true,
  referenceNo: true,
  ledger: { select: { leaseId: true } },
  bill: { select: { type: true, chargeName: true } },
  reversedTransaction: { select: { type: true } },
} satisfies Prisma.DepositTransactionSelect;

type PortalDepositRow = Prisma.DepositTransactionGetPayload<{ select: typeof PORTAL_DEPOSIT_TRANSACTION_SELECT }>;

/** What Residence Care shows on the Deposit held card and the deposit history screen. */
export async function readPortalDeposits(tx: Prisma.TransactionClient, residentId: string): Promise<PortalDepositsResponse> {
  const leases = await tx.lease.findMany({
    where: { residentId },
    select: { id: true, unit: { select: { unitNo: true, property: { select: { name: true } } } } },
    orderBy: { startDate: 'desc' },
  });
  const [summaries, rows] = await Promise.all([
    summarizeDeposits(tx, leases),
    tx.depositTransaction.findMany({
      where: { ledger: { lease: { residentId } } },
      select: PORTAL_DEPOSIT_TRANSACTION_SELECT,
      orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }],
    }),
  ]);
  const sum = (pick: (summary: ResidentDepositSummary) => string) =>
    summaries.reduce((total, summary) => total.plus(pick(summary)), new Prisma.Decimal(0)).toFixed(2);
  return {
    totalHeld: sum((summary) => summary.heldBalance),
    totalPending: sum((summary) => summary.pendingAmount),
    leases: summaries,
    history: rows.map(toPortalEntry),
  };
}

function toPortalEntry(row: PortalDepositRow): PortalDepositEntry {
  const adds =
    row.type === DepositTransactionType.HOLD ||
    (row.type === DepositTransactionType.REVERSAL && row.reversedTransaction?.type !== DepositTransactionType.HOLD);
  return {
    id: row.id,
    leaseId: row.ledger.leaseId,
    type: row.type,
    amount: (adds ? row.amount : row.amount.negated()).toFixed(2),
    occurredOn: toDay(row.occurredOn),
    description: describe(row),
    referenceNo: row.type === DepositTransactionType.REVERSAL ? null : row.referenceNo,
  };
}

function describe(row: PortalDepositRow): string {
  switch (row.type) {
    case DepositTransactionType.HOLD:
      return row.bill ? `${billLabel(row.bill)} received` : 'Deposit received';
    case DepositTransactionType.REFUND:
      return 'Refunded to you';
    case DepositTransactionType.APPLY_TO_BILL:
      return row.bill ? `Used for ${billLabel(row.bill)}` : 'Used for a bill';
    case DepositTransactionType.REVERSAL:
      return row.reversedTransaction?.type === DepositTransactionType.HOLD
        ? 'Correction: deposit payment voided'
        : 'Correction: returned to your deposit';
  }
}
