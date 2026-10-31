import { BillStatus, Prisma } from '@prisma/client';

import { CONFIRMED_PAYMENT_WHERE } from '../bills/confirmed-payment.const';

import { PropertyScope } from '../../core/auth/property-scope';
import type { TenantClient } from '../../core/database/tenant-context';
import { fullName } from './report-format.util';
import type { OutstandingBill } from './receivables.util';

export interface OutstandingBillsFilter {
  organizationId?: string;
  asOf: Date;
  propertyId?: string;
  tenantId?: string;
  tenantIds?: string[];
  /** The caller's property limits. Left out: every property. */
  propertyScope?: PropertyScope;
}

export async function fetchOutstandingBills(
  client: TenantClient,
  filter: OutstandingBillsFilter,
): Promise<OutstandingBill[]> {
  const { organizationId, asOf, propertyId, tenantId, tenantIds, propertyScope = PropertyScope.ALL } = filter;

  const lease: Prisma.LeaseWhereInput = {
    ...(propertyId ? { unit: { propertyId } } : {}),
    ...(tenantId ? { tenantId } : {}),
    ...(tenantIds ? { tenantId: { in: tenantIds } } : {}),
  };

  const bills = await client.bill.findMany({
    where: propertyScope.billWhere({
      ...(organizationId ? { organizationId } : {}),
      createdAt: { lt: nextDay(asOf) },
      OR: [{ status: BillStatus.UNPAID }, { payments: { some: { paidOn: { gt: asOf }, ...CONFIRMED_PAYMENT_WHERE } } }],
      ...(Object.keys(lease).length > 0 ? { lease } : {}),
    }),
    select: {
      id: true,
      type: true,
      amount: true,
      dueDate: true,
      notes: true,
      billingPeriod: true,
      payments: { where: { paidOn: { lte: asOf }, ...CONFIRMED_PAYMENT_WHERE }, select: { amount: true } },
      lease: {
        select: {
          id: true,
          tenant: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
          unit: { select: { id: true, unitNo: true, property: { select: { name: true } } } },
        },
      },
    },
  });

  return bills
    .map((bill) => ({
      billId: bill.id,
      tenantId: bill.lease.tenant.id,
      tenantName: fullName(bill.lease.tenant),
      contactNo: bill.lease.tenant.contactNo,
      leaseId: bill.lease.id,
      unitId: bill.lease.unit.id,
      unitNo: bill.lease.unit.unitNo,
      propertyName: bill.lease.unit.property.name,
      type: bill.type,
      dueDate: bill.dueDate,
      amount: bill.amount,
      paid: bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0)),
      billingPeriod: bill.billingPeriod,
      notes: bill.notes,
    }))
    .filter((bill) => bill.amount.minus(bill.paid).greaterThan(0));
}

function nextDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));
}
