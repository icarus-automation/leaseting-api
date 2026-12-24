import { AuditAction, AuditTargetType, BillStatus, Prisma } from '@prisma/client';

import { isoDay, money } from '../audit-events/audit-display';
import { AuditActor, writeAuditEvent } from '../audit-events/audit-events.service';
import { billSourceUnit, billSourceUnitSelect } from './bill-source';
import { billLabel } from './bill-type-labels.const';

/**
 * A cancelled bill stays on record but is never owed: not payable, editable, remindable,
 * or counted in a balance, report, statement, or the resident portal. Reads that are not
 * already limited to UNPAID or PAID add this filter.
 */
export const NOT_CANCELLED = { status: { not: BillStatus.CANCELLED } } satisfies Prisma.BillWhereInput;

export const CANCELLED_BILL_REFUSAL = 'This bill is cancelled, so it can no longer be paid or changed.';

/** The reason parking pass billing stores on a month it cancels by itself. */
export const PASS_BILL_CANCEL_REASONS = {
  passEnded: 'The parking pass ended before this month started.',
  monthPaidAtCounter: 'This month was paid at the counter.',
  monthPaidByOtherBill: 'This month was paid through another parking pass bill.',
  passStartedOver: 'The pass started over on an earlier payment date, so its later months are billed on new dates.',
  autoRenewOff: 'Auto-renew was turned off before this month was due.',
  paymentVoided: 'The payment for an earlier month was voided before this month was due.',
} as const;

export type PassBillCancelReason = (typeof PASS_BILL_CANCEL_REASONS)[keyof typeof PASS_BILL_CANCEL_REASONS];

/** Who the audit log and the Bills page name for a cancellation nobody made by hand. */
export const SYSTEM_CANCELLER = 'Parking pass billing';

const CANCELLATION_AUDIT_SELECT = {
  id: true,
  organizationId: true,
  type: true,
  chargeName: true,
  amount: true,
  dueDate: true,
  resident: { select: { firstName: true, lastName: true } },
  ...billSourceUnitSelect({ unitNo: true, propertyId: true }),
} satisfies Prisma.BillSelect;

export interface BillCancellation {
  reason: string;
  /** Null when parking pass billing cancels the bill itself. */
  actor: AuditActor | null;
  now?: Date;
}

/**
 * Marks an unpaid bill cancelled and records it in the audit log with the tenant, unit,
 * due date, and reason. The caller holds the bill's lock and has already checked that the
 * bill may be cancelled. Returns false, changing nothing, when the bill is no longer unpaid.
 */
export async function cancelBillRecord(
  tx: Prisma.TransactionClient,
  billId: string,
  cancellation: BillCancellation,
): Promise<boolean> {
  const { reason, actor } = cancellation;
  const { count } = await tx.bill.updateMany({
    where: { id: billId, status: BillStatus.UNPAID },
    data: {
      status: BillStatus.CANCELLED,
      cancelledAt: cancellation.now ?? new Date(),
      cancellationReason: reason,
      cancelledByUserId: actor?.id ?? null,
      cancelledByName: actor?.name ?? null,
    },
  });
  if (count === 0) return false;

  const bill = await tx.bill.findUniqueOrThrow({ where: { id: billId }, select: CANCELLATION_AUDIT_SELECT });
  const unit = billSourceUnit(bill);
  const tenant = `${bill.resident.firstName} ${bill.resident.lastName}`.trim();
  const label = billLabel(bill);
  await writeAuditEvent(tx, {
    organizationId: bill.organizationId,
    action: AuditAction.BILL_CANCELLED,
    actor,
    target: { type: AuditTargetType.BILL, id: bill.id, label: `${label} · ${tenant} · ${unit.unitNo}` },
    propertyId: unit.propertyId,
    before: { status: 'Unpaid' },
    after: {
      status: 'Cancelled',
      label,
      tenant,
      unit: unit.unitNo,
      dueDate: isoDay(bill.dueDate),
      amount: money(bill.amount),
      reason,
      ...(actor ? {} : { cancelledBy: SYSTEM_CANCELLER }),
    },
  });
  return true;
}
