import { BillStatus } from '@prisma/client';

import { billBalance } from '../bills/bill-balance';
import { billSourceUnit, billSourceUnitSelect, billSourceUnitWhere } from '../bills/bill-source';
import { CONFIRMED_PAYMENT_WHERE } from '../bills/confirmed-payment.const';

import { PropertyScope } from '../../core/auth/property-scope';
import type { TenantClient } from '../../core/database/tenant-context';
import { fullName } from './report-format.util';
import type { OutstandingBill } from './receivables.util';

export interface OutstandingBillsFilter {
  organizationId?: string;
  asOf: Date;
  propertyId?: string;
  residentId?: string;
  residentIds?: string[];
  /** The caller's property limits. Left out: every property. */
  propertyScope?: PropertyScope;
}

export async function fetchOutstandingBills(
  client: TenantClient,
  filter: OutstandingBillsFilter,
): Promise<OutstandingBill[]> {
  const { organizationId, asOf, propertyId, residentId, residentIds, propertyScope = PropertyScope.ALL } = filter;

  const bills = await client.bill.findMany({
    where: propertyScope.billWhere({
      ...(organizationId ? { organizationId } : {}),
      createdAt: { lt: nextDay(asOf) },
      OR: [{ status: BillStatus.UNPAID }, { payments: { some: { paidOn: { gt: asOf }, ...CONFIRMED_PAYMENT_WHERE } } }],
      ...(residentId ? { residentId } : {}),
      ...(residentIds ? { residentId: { in: residentIds } } : {}),
      ...(propertyId ? { AND: [billSourceUnitWhere({ propertyId })] } : {}),
    }),
    select: {
      id: true,
      type: true,
      chargeName: true,
      isDeposit: true,
      amount: true,
      dueDate: true,
      notes: true,
      billingPeriod: true,
      leaseId: true,
      ownershipId: true,
      payments: { where: { paidOn: { lte: asOf }, ...CONFIRMED_PAYMENT_WHERE }, select: { amount: true } },
      resident: { select: { id: true, firstName: true, lastName: true, contactNo: true } },
      ...billSourceUnitSelect({ id: true, unitNo: true, propertyId: true, property: { select: { name: true } } }),
    },
  });

  // The payments were read as of `asOf` above, so the balance is what was owed that day.
  return bills.flatMap((bill) => {
    const { paid, balance } = billBalance(bill);
    if (balance.isZero()) return [];
    const unit = billSourceUnit(bill);
    return [
      {
        billId: bill.id,
        residentId: bill.resident.id,
        residentName: fullName(bill.resident),
        contactNo: bill.resident.contactNo,
        leaseId: bill.leaseId,
        ownershipId: bill.ownershipId,
        unitId: unit.id,
        unitNo: unit.unitNo,
        propertyName: unit.property.name,
        propertyId: unit.propertyId,
        type: bill.type,
        chargeName: bill.chargeName,
        isDeposit: bill.isDeposit,
        dueDate: bill.dueDate,
        amount: bill.amount,
        paid,
        billingPeriod: bill.billingPeriod,
        notes: bill.notes,
      },
    ];
  });
}

function nextDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));
}
