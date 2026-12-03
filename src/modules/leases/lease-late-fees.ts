import { ConflictException, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';

import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import {
  LateFeePolicyClient,
  LateFeePolicyResponse,
  LeaseLateFeeColumns,
  defaultLateFeePolicy,
  lateFeePolicyWords,
  lateFeeSourceWord,
  leaseLateFeeColumns,
  leaseLateFeePolicy,
  resolveLeaseLateFeeChoice,
  toLateFeePolicyResponse,
} from '../late-fees/late-fee-policy';
import { UpdateLeaseLateFeesDTO } from './dto/update-lease-late-fees.dto';

/** A lease's automatic late fees, as Lease detail shows them. */
export interface LeaseLateFeesResponse {
  enabled: boolean;
  /** The policy locked on the lease, used while late fees are on. */
  policy: LateFeePolicyResponse | null;
  lockedAt: Date | null;
  /** What choosing the default would lock now: the property's override, else Settings › Late fees, else none. */
  defaultPolicy: LateFeePolicyResponse | null;
}

export const LEASE_LATE_FEE_SELECT = {
  autoLateFeesEnabled: true,
  lateFeeSource: true,
  lateFeeGraceDays: true,
  lateFeeBasis: true,
  lateFeeFixedAmount: true,
  lateFeePercentRate: true,
  lateFeePolicyAt: true,
} satisfies Prisma.LeaseSelect;

type LeaseLateFeeRow = LeaseLateFeeColumns & { autoLateFeesEnabled: boolean; lateFeePolicyAt: Date | null };

export async function readLeaseLateFees(
  client: LateFeePolicyClient,
  lease: LeaseLateFeeRow,
  propertyId: string,
): Promise<LeaseLateFeesResponse> {
  return {
    enabled: lease.autoLateFeesEnabled,
    policy: toLateFeePolicyResponse(leaseLateFeePolicy(lease)),
    lockedAt: lease.lateFeePolicyAt,
    defaultPolicy: toLateFeePolicyResponse(await defaultLateFeePolicy(client, propertyId)),
  };
}

/**
 * Turns automatic late fees on or off for one lease, locking the chosen policy on it.
 * Off with no policy keeps the locked one; off with a policy replaces it for later.
 */
export async function updateLeaseLateFees(
  tx: Prisma.TransactionClient,
  audit: AuditEventsService,
  input: { organizationId: string; leaseId: string; body: UpdateLeaseLateFeesDTO; actor: AuditActor | null },
): Promise<LeaseLateFeesResponse> {
  const existing = await tx.lease.findFirst({
    where: { id: input.leaseId },
    select: {
      ...LEASE_LATE_FEE_SELECT,
      id: true,
      terminatedAt: true,
      resident: { select: { firstName: true, lastName: true } },
      unit: { select: { unitNo: true, propertyId: true } },
    },
  });
  if (!existing) throw new NotFoundException('Lease not found');
  if (input.body.enabled && existing.terminatedAt) {
    throw new ConflictException('This lease is terminated, so late fees cannot be turned on.');
  }

  const chosen = await resolveLeaseLateFeeChoice(tx, existing.unit.propertyId, input.body);
  const data = chosen ? leaseLateFeeColumns(chosen, input.body.enabled) : { autoLateFeesEnabled: false };
  const updated = await tx.lease.update({ where: { id: existing.id }, data, select: LEASE_LATE_FEE_SELECT });

  const before = lateFeeAuditWords(existing);
  const after = lateFeeAuditWords(updated);
  if (JSON.stringify(before) !== JSON.stringify(after) || chosen) {
    await audit.record(tx, {
      organizationId: input.organizationId,
      action: AuditAction.LEASE_LATE_FEES_CHANGED,
      actor: input.actor,
      target: {
        type: AuditTargetType.LEASE,
        id: existing.id,
        label: `${existing.resident.firstName} ${existing.resident.lastName}`.trim() + ` · ${existing.unit.unitNo}`,
      },
      propertyId: existing.unit.propertyId,
      before,
      after: { ...after, ...(input.body.enabled && { legalConfirmed: 'Yes' }) },
    });
  }
  return readLeaseLateFees(tx, updated, existing.unit.propertyId);
}

/** A lease's late fees in words, for the audit log. */
export function lateFeeAuditWords(lease: LeaseLateFeeRow): Prisma.InputJsonObject {
  return {
    automaticLateFees: lease.autoLateFeesEnabled ? 'On' : 'Off',
    policy: lateFeeSourceWord(lease.lateFeeSource),
    fee: lateFeePolicyWords(leaseLateFeePolicy(lease)),
  };
}
