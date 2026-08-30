import { BillStatus, Prisma } from '@prisma/client';

import { CONFIRMED_PAYMENT_WHERE } from '../../common/constants/confirmed-payment.const';

import type { TenantClient } from '../../core/database/tenant-context';
import { fullName } from './report-format.util';
import type { OutstandingBill } from './receivables.util';

export interface OutstandingBillsFilter {
  asOf: Date;
  propertyId?: string;
  tenantId?: string;
  /**
   * Restrict to a known set of tenants.
   *
   * Exists so a paginated grid can price just the rows it is about to render
   * instead of reading every open bill in the organization to fill one column.
   * An empty array means "none" and is honoured as such — callers that mean
   * "no restriction" leave it undefined.
   */
  tenantIds?: string[];
}

/**
 * Every bill still carrying a balance on `asOf`, netted against payments
 * recorded on or before that date.
 *
 * The candidate set is deliberately narrow. A bill was open on `asOf` only if
 * it is open now, or if the money that closed it arrived afterwards — so the
 * OR below is the complete set, and for the common `asOf = today` case it
 * collapses to a plain indexed lookup on unpaid bills instead of a scan of
 * every bill the organization has ever raised.
 *
 * Bills entered after `asOf` are excluded: "as of" means as the books stood
 * that day, not as we later learned they should have.
 *
 * This lives apart from ReceivablesService because Kit reads it too, from a
 * background job with no request to take a scoped client from. Sharing the one
 * query is the point: an assistant quoting a balance the AR report disagrees
 * with is worse than an assistant that quotes none.
 */
export async function fetchOutstandingBills(
  client: TenantClient,
  filter: OutstandingBillsFilter,
): Promise<OutstandingBill[]> {
  const { asOf, propertyId, tenantId, tenantIds } = filter;

  // Merged into one `lease` clause rather than spread three times: an object
  // spread keeps the last key that wins, so separate spreads would silently
  // drop the property narrowing the moment a tenant narrowing was also asked
  // for — a filtered report quietly widening to the whole portfolio.
  const lease: Prisma.LeaseWhereInput = {
    ...(propertyId ? { unit: { propertyId } } : {}),
    ...(tenantId ? { tenantId } : {}),
    ...(tenantIds ? { tenantId: { in: tenantIds } } : {}),
  };

  const bills = await client.bill.findMany({
    where: {
      createdAt: { lt: nextDay(asOf) },
      OR: [{ status: BillStatus.UNPAID }, { payments: { some: { paidOn: { gt: asOf }, ...CONFIRMED_PAYMENT_WHERE } } }],
      ...(Object.keys(lease).length > 0 ? { lease } : {}),
    },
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
    // An overpaid bill nets below zero; it is settled, not a receivable.
    .filter((bill) => bill.amount.minus(bill.paid).greaterThan(0));
}

function nextDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));
}
