import { BillStatus, MaintenanceRequestStatus, ParkingShiftStatus, PaymentSubmissionStatus } from '@prisma/client';

import type { TenantClient } from '../../../core/database/tenant-context';
import type { AttentionLinkType } from '../attention/attention.types';
import type { ResolvedItem } from './brief-content';

/** What a resolved item says when its record is gone or reads no differently. */
export const NO_LONGER_LISTED = 'No longer needs attention.';

const BILL_OUTCOME: Partial<Record<BillStatus, string>> = {
  [BillStatus.PAID]: 'Paid.',
  [BillStatus.CANCELLED]: 'Cancelled.',
};

const SUBMISSION_OUTCOME: Partial<Record<PaymentSubmissionStatus, string>> = {
  [PaymentSubmissionStatus.APPROVED]: 'Approved.',
  [PaymentSubmissionStatus.REJECTED]: 'Rejected.',
  [PaymentSubmissionStatus.CANCELLED]: 'Withdrawn by the tenant.',
};

const WORK_ORDER_OUTCOME: Partial<Record<MaintenanceRequestStatus, string>> = {
  [MaintenanceRequestStatus.RESOLVED]: 'Marked fixed.',
  [MaintenanceRequestStatus.CANCELLED]: 'Cancelled.',
  [MaintenanceRequestStatus.IN_PROGRESS]: 'Work started.',
};

/**
 * What became of each departed item, read from its record now. Only states a
 * status the record holds; anything else reads as no longer needing attention.
 */
export async function describeResolutions(
  client: TenantClient,
  departed: readonly Omit<ResolvedItem, 'outcome'>[],
): Promise<ResolvedItem[]> {
  const idsOf = (type: AttentionLinkType) => departed.filter((item) => item.link.type === type).map((item) => item.link.id);
  const [bills, submissions, workOrders, shifts, leases] = await Promise.all([
    client.bill.findMany({ where: { id: { in: idsOf('bill') } }, select: { id: true, status: true } }),
    client.paymentSubmission.findMany({
      where: { id: { in: idsOf('payment_submission') } },
      select: { id: true, status: true },
    }),
    client.maintenanceRequest.findMany({
      where: { id: { in: idsOf('work_order') } },
      select: { id: true, status: true },
    }),
    client.parkingShift.findMany({ where: { id: { in: idsOf('parking_shift') } }, select: { id: true, status: true } }),
    client.lease.findMany({ where: { id: { in: idsOf('lease') } }, select: { id: true, terminatedAt: true } }),
  ]);

  const outcomes = new Map<string, string | undefined>([
    ...bills.map((bill) => [bill.id, BILL_OUTCOME[bill.status]] as const),
    ...submissions.map((submission) => [submission.id, SUBMISSION_OUTCOME[submission.status]] as const),
    ...workOrders.map((request) => [request.id, WORK_ORDER_OUTCOME[request.status]] as const),
    ...shifts.map((shift) => [shift.id, shift.status === ParkingShiftStatus.CONFIRMED ? 'Verified.' : undefined] as const),
    ...leases.map((lease) => [lease.id, lease.terminatedAt ? 'Lease terminated.' : undefined] as const),
  ]);

  return departed.map((item) => ({ ...item, outcome: outcomes.get(item.link.id) ?? NO_LONGER_LISTED }));
}
