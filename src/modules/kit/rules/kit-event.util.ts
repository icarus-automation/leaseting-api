import { KitEventType, Prisma } from '@prisma/client';

export function rentOverdueKey(tenantId: string): string {
  return `${KitEventType.RENT_OVERDUE}:tenant:${tenantId}`;
}

export function leaseExpiringKey(leaseId: string, stageDays: number): string {
  return `${KitEventType.LEASE_EXPIRING}:${leaseId}:${stageDays}d`;
}

export function unitVacantKey(unitId: string): string {
  return `${KitEventType.UNIT_VACANT}:${unitId}`;
}

export interface OverdueRentBill {
  tenantId: string;
  tenantName: string;
  unitNo: string;
  propertyId: string;
  daysOverdue: number;
  outstanding: Prisma.Decimal;
}

export interface OverdueRentGroup {
  dedupeKey: string;
  tenantId: string;
  tenantName: string;
  unitNo: string;
  /** Every property the tenant owes rent at, sorted. */
  propertyIds: string[];
  daysOverdue: number;
  outstanding: Prisma.Decimal;
}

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
      propertyIds: [...new Set(group.map((bill) => bill.propertyId))].sort(),
      daysOverdue: worst.daysOverdue,
      outstanding,
    };
  });
}
