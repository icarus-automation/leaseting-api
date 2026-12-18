import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { NOT_CANCELLED } from '../../bills/bill-cancellation';
import { billSourceUnit, billSourceUnitSelect } from '../../bills/bill-source';
import { CONFIRMED_PAYMENT_WHERE } from '../../bills/confirmed-payment.const';
import { fullName } from '../../reports/report-format.util';
import { formatValue } from './dataset-format.util';
import { dateSchema, defineDataset, idSchema, resolveAsOf } from './dataset.types';
import { tenantEntity, withEntities } from './kit-entity';

const MONTH_COUNT = 3;

const params = z.object({
  asOf: dateSchema,
  propertyId: idSchema,
});

interface PayerState {
  residentId: string;
  residentName: string;
  propertyNames: Set<string>;
  unitNos: Set<string>;
  months: Set<string>;
  billsReviewed: number;
  amountPaid: Prisma.Decimal;
  latestDueDate: Date | null;
  latestPaidOn: Date | null;
  allOnTime: boolean;
}

export const onTimePayersDataset = defineDataset({
  id: 'on_time_payers',
  title: 'On-time Payers',
  summary:
    'Current tenants whose every bill due in each of the last three calendar months was fully ' +
    'paid on or before its due date. Use for "who pays on time" and reliable payer questions.',
  paramsDoc: 'asOf (yyyy-mm-dd, defaults to today), property (property name)',
  params,
  columns: [
    { id: 'residentName', header: 'Tenant', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'periodFrom', header: 'Review From', kind: 'date' },
    { id: 'periodTo', header: 'Review To', kind: 'date' },
    { id: 'billsReviewed', header: 'Bills Reviewed', kind: 'number' },
    { id: 'amountPaid', header: 'Paid On Time', kind: 'money' },
    { id: 'latestDueDate', header: 'Latest Due Date', kind: 'date' },
    { id: 'latestPaidOn', header: 'Latest Paid On', kind: 'date' },
  ],
  defaultColumns: [
    'residentName',
    'propertyName',
    'unitNo',
    'billsReviewed',
    'amountPaid',
    'latestDueDate',
    'latestPaidOn',
  ],

  describe: (filters) => {
    const asOf = resolveAsOf(filters.asOf);
    return [
      'current tenants who paid every bill on or before its due date in each of the last 3 months',
      `${formatValue(firstReviewMonth(asOf), 'date')} to ${formatValue(asOf, 'date')}`,
      filters.propertyId ? 'one property' : 'all properties',
    ];
  },

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const asOf = resolveAsOf(filters.asOf);
    const periodFrom = firstReviewMonth(asOf);
    const expectedMonths = reviewMonths(asOf);

    const bills = await client.bill.findMany({
      where: propertyScope.billWhere({
        organizationId,
        dueDate: { gte: periodFrom, lte: asOf },
        ...NOT_CANCELLED,
        // The cohort is tenants: bills under a lease still in force on asOf.
        lease: {
          terminatedAt: null,
          startDate: { lte: asOf },
          endDate: { gte: asOf },
          resident: { isArchived: false },
          ...(filters.propertyId ? { unit: { propertyId: filters.propertyId } } : {}),
        },
      }),
      orderBy: { dueDate: 'asc' },
      select: {
        amount: true,
        dueDate: true,
        payments: {
          where: CONFIRMED_PAYMENT_WHERE,
          orderBy: { paidOn: 'asc' },
          select: { amount: true, paidOn: true },
        },
        resident: { select: { id: true, firstName: true, lastName: true } },
        ...billSourceUnitSelect({ unitNo: true, property: { select: { name: true } } }),
      },
    });

    const byResident = new Map<string, PayerState>();
    for (const bill of bills) {
      const resident = bill.resident;
      const unit = billSourceUnit(bill);
      const state = byResident.get(resident.id) ?? {
        residentId: resident.id,
        residentName: fullName(resident),
        propertyNames: new Set<string>(),
        unitNos: new Set<string>(),
        months: new Set<string>(),
        billsReviewed: 0,
        amountPaid: new Prisma.Decimal(0),
        latestDueDate: null,
        latestPaidOn: null,
        allOnTime: true,
      };

      const paidOn = settledOn(bill.amount, bill.payments);
      state.propertyNames.add(unit.property.name);
      state.unitNos.add(unit.unitNo);
      state.months.add(monthKey(bill.dueDate));
      state.billsReviewed += 1;
      state.amountPaid = state.amountPaid.plus(bill.amount);
      state.allOnTime &&= paidOn !== null && paidOn <= bill.dueDate;

      if (state.latestDueDate === null || bill.dueDate >= state.latestDueDate) {
        state.latestDueDate = bill.dueDate;
        state.latestPaidOn = paidOn;
      }
      byResident.set(resident.id, state);
    }

    return [...byResident.values()]
      .filter(
        (state) =>
          state.allOnTime &&
          expectedMonths.every((month) => state.months.has(month)),
      )
      .sort((left, right) => left.residentName.localeCompare(right.residentName))
      .slice(0, limit)
      .map((state) => {
        const unitNo = [...state.unitNos].sort().join(', ');
        return withEntities(
          {
            residentName: state.residentName,
            propertyName: [...state.propertyNames].sort().join(', '),
            unitNo,
            periodFrom,
            periodTo: asOf,
            billsReviewed: state.billsReviewed,
            amountPaid: state.amountPaid.toNumber(),
            latestDueDate: state.latestDueDate,
            latestPaidOn: state.latestPaidOn,
          },
          [tenantEntity({ id: state.residentId, name: state.residentName, unitNo })],
        );
      });
  },
});

function firstReviewMonth(asOf: Date): Date {
  return new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - (MONTH_COUNT - 1), 1));
}

function reviewMonths(asOf: Date): string[] {
  return Array.from({ length: MONTH_COUNT }, (_, index) =>
    monthKey(new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - index, 1))),
  );
}

function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function settledOn(
  amount: Prisma.Decimal,
  payments: { amount: Prisma.Decimal; paidOn: Date }[],
): Date | null {
  let paid = new Prisma.Decimal(0);
  for (const payment of payments) {
    paid = paid.plus(payment.amount);
    if (paid.greaterThanOrEqualTo(amount)) return payment.paidOn;
  }
  return null;
}
