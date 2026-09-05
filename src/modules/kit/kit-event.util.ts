import { KitEventType, Prisma } from '@prisma/client';

/**
 * Stable identity for one *stage* of one issue.
 *
 * Shared rather than inlined at the point of detection so other modules can
 * retire an event the instant its cause disappears — a bill that gets settled
 * at 10am must not keep nagging until the nightly sweep runs.
 */
export function rentOverdueKey(tenantId: string): string {
  return `${KitEventType.RENT_OVERDUE}:tenant:${tenantId}`;
}

export function leaseExpiringKey(leaseId: string, stageDays: number): string {
  return `${KitEventType.LEASE_EXPIRING}:${leaseId}:${stageDays}d`;
}

export function unitVacantKey(unitId: string): string {
  return `${KitEventType.UNIT_VACANT}:${unitId}`;
}

/** One overdue rent bill, already reduced to what the merge needs. */
export interface OverdueRentBill {
  tenantId: string;
  tenantName: string;
  unitNo: string;
  daysOverdue: number;
  outstanding: Prisma.Decimal;
}

/** A tenant's overdue rent, merged from however many bills produced it. */
export interface OverdueRentGroup {
  dedupeKey: string;
  tenantId: string;
  tenantName: string;
  unitNo: string;
  daysOverdue: number;
  outstanding: Prisma.Decimal;
}

/**
 * One row per tenant, never one per bill.
 *
 * A tenant with two overdue rent bills is one debt to chase, not two — before
 * this, each bill got its own dedupe key, so the same tenant could show up
 * twice on the dashboard and in the badge count with two different "days
 * overdue" figures and no way to tell they were the same problem. The oldest
 * bill's day count drives urgency (the strongest fact wins); the outstanding
 * total is summed so the amount Kit states is the tenant's whole balance, not
 * whichever bill happened to be picked.
 */
export function groupOverdueRentByTenant(bills: readonly OverdueRentBill[]): OverdueRentGroup[] {
  const byTenant = new Map<string, OverdueRentBill[]>();
  for (const bill of bills) {
    const group = byTenant.get(bill.tenantId);
    if (group) group.push(bill);
    else byTenant.set(bill.tenantId, [bill]);
  }

  return [...byTenant.entries()].map(([tenantId, group]) => {
    const worst = group.reduce((oldest, bill) => (bill.daysOverdue > oldest.daysOverdue ? bill : oldest));
    const outstanding = group.reduce((sum, bill) => sum.plus(bill.outstanding), new Prisma.Decimal(0));
    return {
      dedupeKey: rentOverdueKey(tenantId),
      tenantId,
      tenantName: worst.tenantName,
      unitNo: worst.unitNo,
      daysOverdue: worst.daysOverdue,
      outstanding,
    };
  });
}
