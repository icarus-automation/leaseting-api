import { BillStatus, PaymentMethod, Prisma } from '@prisma/client';
import { z } from 'zod';

import { billSourceUnit, billSourceUnitSelect, billSourceUnitWhere } from '../../bills/bill-source';
import { fullName, paymentMethodLabel, paymentMethodWithDestination } from '../../reports/report-format.util';
import { dateOnlyToday } from '../../../common/utils/date.util';
import { formatValue, kitBillLabel, toNumber } from './dataset-format.util';
import { billEntity, tenantEntity, withEntities } from './kit-entity';
import {
  addDays,
  dateSchema,
  defineDataset,
  idSchema,
  residentIdsSchema,
  residentsPhrase,
  resolveAsOf,
  resolveDate,
} from './dataset.types';

const DEFAULT_WINDOW_DAYS = 90;

const params = z.object({
  from: dateSchema,
  to: dateSchema,
  propertyId: idSchema,
  residentIds: residentIdsSchema,
  method: z.enum(PaymentMethod).optional().catch(undefined),
});

export const paymentsDataset = defineDataset({
  id: 'payments',
  title: 'Payments Received',
  summary:
    'Tenant bill payments actually collected, with the date, tenant, unit, bill settled, amount, method ' +
    '(with the destination an online payment went to) ' +
    'and reference number. Use for collection summaries, receipt logs, remittance reports, ' +
    '"what did we collect", "who paid". Refundable deposits are not revenue and are left out; ' +
    'a deposit applied to a bill shows here with method DEPOSIT. Deposits themselves are in deposits. ' +
    'Parking gate fees are not here: ' +
    'use the parking_ datasets for parking money.',
  paramsDoc:
    'from and to (yyyy-mm-dd, defaults to the last 90 days), property (property name), search (tenant name), ' +
    `method (${Object.values(PaymentMethod).join(' | ')})`,
  byResident: true,
  params,
  columns: [
    { id: 'paidOn', header: 'Paid On', kind: 'date' },
    { id: 'residentName', header: 'Tenant', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'billType', header: 'For', kind: 'text' },
    { id: 'amount', header: 'Amount', kind: 'money' },
    { id: 'method', header: 'Method', kind: 'text' },
    { id: 'referenceNo', header: 'Reference', kind: 'text' },
    { id: 'notes', header: 'Notes', kind: 'text' },
  ],
  defaultColumns: ['paidOn', 'residentName', 'unitNo', 'billType', 'amount', 'method'],

  describe: (filters) => {
    const to = resolveAsOf(filters.to);
    const from = resolveDate(filters.from, addDays(to, -DEFAULT_WINDOW_DAYS));
    return [
      'payments received',
      `${formatValue(from, 'date')} to ${formatValue(to, 'date')}`,
      filters.method ? `${paymentMethodLabel(filters.method)} only` : null,
      filters.propertyId ? 'one property' : null,
      residentsPhrase(filters.residentIds),
    ].filter((phrase) => phrase !== null);
  },

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const to = resolveAsOf(filters.to);
    const from = resolveDate(filters.from, addDays(to, -DEFAULT_WINDOW_DAYS));

    const billWhere: Prisma.BillWhereInput = {
      // A paid deposit is held for the tenant, not collected revenue.
      isDeposit: false,
      ...(filters.propertyId ? billSourceUnitWhere({ propertyId: filters.propertyId }) : {}),
      ...(filters.residentIds ? { residentId: { in: filters.residentIds } } : {}),
    };

    const payments = await client.payment.findMany({
      where: propertyScope.paymentWhere({
        organizationId,
        paidOn: { gte: from, lte: to },
        voidedAt: null,
        ...(filters.method ? { method: filters.method } : {}),
        bill: billWhere,
      }),
      orderBy: { paidOn: 'desc' },
      take: limit,
      select: {
        amount: true,
        paidOn: true,
        method: true,
        destination: { select: { displayName: true } },
        referenceNo: true,
        notes: true,
        bill: {
          select: {
            id: true,
            type: true,
            chargeName: true,
            isDeposit: true,
            status: true,
            amount: true,
            dueDate: true,
            resident: { select: { id: true, firstName: true, lastName: true } },
            ...billSourceUnitSelect({ unitNo: true, property: { select: { name: true } } }),
          },
        },
      },
    });

    return payments.map((payment) => {
      const unit = billSourceUnit(payment.bill);
      const { bill } = payment;
      const residentName = fullName(bill.resident);
      return withEntities({
        paidOn: payment.paidOn,
        residentName,
        propertyName: unit.property.name,
        unitNo: unit.unitNo,
        billType: kitBillLabel(bill),
        amount: toNumber(payment.amount),
        method: paymentMethodWithDestination(payment.method, payment.destination?.displayName),
        referenceNo: payment.referenceNo,
        notes: payment.notes,
      }, [
        billEntity({ ...bill, paid: bill.status === BillStatus.PAID, asOf: dateOnlyToday() }),
        tenantEntity({ id: bill.resident.id, name: residentName, unitNo: unit.unitNo }),
      ]);
    });
  },
});
