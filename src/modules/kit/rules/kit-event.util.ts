import { KitEventType, Prisma } from '@prisma/client';

export function rentOverdueKey(residentId: string): string {
  return `${KitEventType.RENT_OVERDUE}:resident:${residentId}`;
}

export function leaseExpiringKey(leaseId: string, stageDays: number): string {
  return `${KitEventType.LEASE_EXPIRING}:${leaseId}:${stageDays}d`;
}

export function unitVacantKey(unitId: string): string {
  return `${KitEventType.UNIT_VACANT}:${unitId}`;
}

export interface OverdueRentBill {
  residentId: string;
  residentName: string;
  unitNo: string;
  propertyId: string;
  daysOverdue: number;
  outstanding: Prisma.Decimal;
}

export interface OverdueRentGroup {
  dedupeKey: string;
  residentId: string;
  residentName: string;
  unitNo: string;
  /** Every property the resident owes rent at, sorted. */
  propertyIds: string[];
  daysOverdue: number;
  outstanding: Prisma.Decimal;
}

export function groupOverdueRentByResident(bills: readonly OverdueRentBill[]): OverdueRentGroup[] {
  const byResident = new Map<string, OverdueRentBill[]>();
  for (const bill of bills) {
    const group = byResident.get(bill.residentId);
    if (group) group.push(bill);
    else byResident.set(bill.residentId, [bill]);
  }

  return [...byResident.entries()].map(([residentId, group]) => {
    const worst = group.reduce((oldest, bill) => (bill.daysOverdue > oldest.daysOverdue ? bill : oldest));
    const outstanding = group.reduce((sum, bill) => sum.plus(bill.outstanding), new Prisma.Decimal(0));
    return {
      dedupeKey: rentOverdueKey(residentId),
      residentId,
      residentName: worst.residentName,
      unitNo: worst.unitNo,
      propertyIds: [...new Set(group.map((bill) => bill.propertyId))].sort(),
      daysOverdue: worst.daysOverdue,
      outstanding,
    };
  });
}
