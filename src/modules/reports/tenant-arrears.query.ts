import { BillType, Prisma } from '@prisma/client';

import { daysBetweenUtc } from '../../common/utils/date.util';
import type { TenantClient } from '../../core/database/tenant-context';
import { fetchOutstandingBills } from './receivables.query';

export interface TenantArrearsFilter {
  asOf: Date;
  /** Count only balances of this bill type — "unpaid *water* bills". */
  billType?: BillType;
  /** Drop bills not yet past their due date. */
  overdueOnly?: boolean;
  propertyId?: string;
  /** Price only these tenants, rather than reading every open bill. */
  tenantIds?: string[];
}

/** What one tenant currently owes, under whatever narrowing was asked for. */
export interface TenantArrears {
  tenantId: string;
  balance: Prisma.Decimal;
  billCount: number;
  /** Days past due on the oldest still-open bill; 0 when nothing is late. */
  maxDaysOverdue: number;
}

/**
 * Arrears rolled up per tenant, netted against payments.
 *
 * Built on {@link fetchOutstandingBills} rather than its own query for one
 * reason: the tenants grid, the AR report and Kit must never disagree about
 * what a person owes. A second query that computes the same figure a slightly
 * different way is a bug with a long fuse — it only shows up when a manager
 * has two screens open.
 *
 * Returned as a map because every caller is answering "which tenants match",
 * then looking up the ones it kept.
 */
export async function fetchTenantArrears(
  client: TenantClient,
  filter: TenantArrearsFilter,
): Promise<Map<string, TenantArrears>> {
  const bills = await fetchOutstandingBills(client, {
    asOf: filter.asOf,
    propertyId: filter.propertyId,
    tenantIds: filter.tenantIds,
  });

  const arrears = new Map<string, TenantArrears>();

  for (const bill of bills) {
    if (filter.billType && bill.type !== filter.billType) continue;

    // Negative until the due date passes, which is exactly what overdueOnly
    // filters on — rent raised ahead of its due date is owed, not late.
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

/**
 * The tenant ids matching an arrears threshold.
 *
 * `minBalance` of zero means "owes anything at all" — every tenant in the map
 * already carries a positive balance, so the comparison is only doing work
 * once a real floor is set.
 */
export function tenantIdsOwingAtLeast(
  arrears: Map<string, TenantArrears>,
  minBalance: number,
): string[] {
  const floor = new Prisma.Decimal(minBalance);
  return [...arrears.values()]
    .filter((entry) => entry.balance.greaterThanOrEqualTo(floor))
    .map((entry) => entry.tenantId);
}
