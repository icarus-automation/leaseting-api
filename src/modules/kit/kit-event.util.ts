import { KitEventType } from '@prisma/client';

/**
 * Stable identity for one *stage* of one issue.
 *
 * Shared rather than inlined at the point of detection so other modules can
 * retire an event the instant its cause disappears — a bill that gets settled
 * at 10am must not keep nagging until the nightly sweep runs.
 */
export function rentOverdueKey(billId: string): string {
  return `${KitEventType.RENT_OVERDUE}:${billId}`;
}

export function leaseExpiringKey(leaseId: string, stageDays: number): string {
  return `${KitEventType.LEASE_EXPIRING}:${leaseId}:${stageDays}d`;
}

export function unitVacantKey(unitId: string): string {
  return `${KitEventType.UNIT_VACANT}:${unitId}`;
}
