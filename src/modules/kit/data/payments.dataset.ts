import { PaymentMethod } from '@prisma/client';
import { z } from 'zod';

import { billTypeLabel, fullName, paymentMethodLabel } from '../../reports/report-format.util';
import { formatValue, toNumber } from './dataset-format.util';
import { addDays, dateSchema, defineDataset, idSchema, resolveAsOf, resolveDate } from './dataset.types';

const DEFAULT_WINDOW_DAYS = 90;

const params = z.object({
  from: dateSchema,
  to: dateSchema,
  propertyId: idSchema,
  residentId: idSchema,
  method: z.enum(PaymentMethod).optional().catch(undefined),
});

export const paymentsDataset = defineDataset({
  id: 'payments',
  title: 'Payments Received',
  summary:
    'Payments actually collected, with the date, tenant, unit, bill settled, amount, method ' +
    'and reference number. Use for collection summaries, receipt logs, remittance reports, ' +
    '"what did we collect", "who paid".',
  paramsDoc:
    'from and to (yyyy-mm-dd, defaults to the last 90 days), propertyId, residentId, ' +
    `method (${Object.values(PaymentMethod).join(' | ')})`,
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
      filters.residentId ? 'one tenant' : null,
    ].filter((phrase) => phrase !== null);
  },

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const to = resolveAsOf(filters.to);
    const from = resolveDate(filters.from, addDays(to, -DEFAULT_WINDOW_DAYS));

    const payments = await client.payment.findMany({
      where: propertyScope.paymentWhere({
        organizationId,
        paidOn: { gte: from, lte: to },
        voidedAt: null,
        ...(filters.method ? { method: filters.method } : {}),
        ...(filters.propertyId ? { bill: { lease: { unit: { propertyId: filters.propertyId } } } } : {}),
        ...(filters.residentId ? { bill: { lease: { residentId: filters.residentId } } } : {}),
      }),
      orderBy: { paidOn: 'desc' },
      take: limit,
      select: {
        amount: true,
        paidOn: true,
        method: true,
        referenceNo: true,
        notes: true,
        bill: {
          select: {
            type: true,
            lease: {
              select: {
                resident: { select: { firstName: true, lastName: true } },
                unit: { select: { unitNo: true, property: { select: { name: true } } } },
              },
            },
          },
        },
      },
    });

    return payments.map((payment) => ({
      paidOn: payment.paidOn,
      residentName: fullName(payment.bill.lease.resident),
      propertyName: payment.bill.lease.unit.property.name,
      unitNo: payment.bill.lease.unit.unitNo,
      billType: billTypeLabel(payment.bill.type),
      amount: toNumber(payment.amount),
      method: paymentMethodLabel(payment.method),
      referenceNo: payment.referenceNo,
      notes: payment.notes,
    }));
  },
});
