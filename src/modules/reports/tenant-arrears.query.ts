import { BillType, Prisma } from '@prisma/client';

import { daysBetweenUtc } from '../../common/utils/date.util';
import type { PropertyScope } from '../../core/auth/property-scope';
import type { TenantClient } from '../../core/database/tenant-context';
import { fetchOutstandingBills } from './receivables.query';

export interface TenantArrearsFilter {
  asOf: Date;
  billType?: BillType;
  overdueOnly?: boolean;
  propertyId?: string;
  tenantIds?: string[];
  /** Only bills at the caller's properties. Left out: every property. */
  propertyScope?: PropertyScope;
}

export interface TenantArrears {
  tenantId: string;
  balance: Prisma.Decimal;
  billCount: number;
  maxDaysOverdue: number;
}

export async function fetchTenantArrears(
  client: TenantClient,
  filter: TenantArrearsFilter,
): Promise<Map<string, TenantArrears>> {
  const bills = await fetchOutstandingBills(client, {
    asOf: filter.asOf,
    propertyId: filter.propertyId,
    tenantIds: filter.tenantIds,
    propertyScope: filter.propertyScope,
  });

  const arrears = new Map<string, TenantArrears>();

  for (const bill of bills) {
    if (filter.billType && bill.type !== filter.billType) continue;

    const daysOverdue = daysBetweenUtc(bill.dueDate, filter.asOf);
    if (filter.overdueOnly && daysOverdue <= 0) continue;

    const existing = arrears.get(bill.tenantId);
    const balance = bill.amount.minus(bill.paid);

    if (!existing) {
      arrears.set(bill.tenantId, {
        tenantId: bill.tenantId,
        balance,
        billCount: 1,
        maxDaysOverdue: Math.max(daysOverdue, 0),
      });
      continue;
    }

    existing.balance = existing.balance.plus(balance);
    existing.billCount += 1;
    existing.maxDaysOverdue = Math.max(existing.maxDaysOverdue, daysOverdue, 0);
  }

  return arrears;
}

export function tenantIdsOwingAtLeast(
  arrears: Map<string, TenantArrears>,
  minBalance: number,
): string[] {
  const floor = new Prisma.Decimal(minBalance);
  return [...arrears.values()]
    .filter((entry) => entry.balance.greaterThanOrEqualTo(floor))
    .map((entry) => entry.tenantId);
}
