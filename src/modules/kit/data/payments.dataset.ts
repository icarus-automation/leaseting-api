import { PaymentMethod } from '@prisma/client';
import { z } from 'zod';

import { billTypeLabel, fullName, paymentMethodLabel } from '../../reports/report-format.util';
import { formatValue, toNumber } from './dataset-format.util';
import { addDays, dateSchema, defineDataset, idSchema, resolveAsOf, resolveDate } from './dataset.types';

/** A quarter back — long enough to cover "recent", short enough to stay fast. */
const DEFAULT_WINDOW_DAYS = 90;

const params = z.object({
  from: dateSchema,
  to: dateSchema,
  propertyId: idSchema,
  tenantId: idSchema,
  method: z.enum(PaymentMethod).optional().catch(undefined),
});

/** Money received, newest first. The other half of the unpaid_bills picture. */
export const paymentsDataset = defineDataset({
  id: 'payments',
  title: 'Payments Received',
  summary:
    'Payments actually collected, with the date, tenant, unit, bill settled, amount, method ' +
    'and reference number. Use for collection summaries, receipt logs, remittance reports, ' +
    '"what did we collect", "who paid".',
  paramsDoc:
    'from and to (yyyy-mm-dd, defaults to the last 90 days), propertyId, tenantId, ' +
    `method (${Object.values(PaymentMethod).join(' | ')})`,
  params,
  columns: [
    { id: 'paidOn', header: 'Paid On', kind: 'date' },
    { id: 'tenantName', header: 'Tenant', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'billType', header: 'For', kind: 'text' },
    { id: 'amount', header: 'Amount', kind: 'money' },
    { id: 'method', header: 'Method', kind: 'text' },
    { id: 'referenceNo', header: 'Reference', kind: 'text' },
    { id: 'notes', header: 'Notes', kind: 'text' },
  ],
  defaultColumns: ['paidOn', 'tenantName', 'unitNo', 'billType', 'amount', 'method'],

  describe: (filters) => {
    const to = resolveAsOf(filters.to);
    const from = resolveDate(filters.from, addDays(to, -DEFAULT_WINDOW_DAYS));
    return [
      'payments received',
      `${formatValue(from, 'date')} to ${formatValue(to, 'date')}`,
      filters.method ? `${paymentMethodLabel(filters.method)} only` : null,
      filters.propertyId ? 'one property' : null,
      filters.tenantId ? 'one tenant' : null,
    ].filter((phrase) => phrase !== null);
  },

  async fetch(client, filters, limit) {
    const to = resolveAsOf(filters.to);
    const from = resolveDate(filters.from, addDays(to, -DEFAULT_WINDOW_DAYS));

    const payments = await client.payment.findMany({
      where: {
        paidOn: { gte: from, lte: to },
        voidedAt: null,
        ...(filters.method ? { method: filters.method } : {}),
        ...(filters.propertyId ? { bill: { lease: { unit: { propertyId: filters.propertyId } } } } : {}),
        ...(filters.tenantId ? { bill: { lease: { tenantId: filters.tenantId } } } : {}),
      },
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
                tenant: { select: { firstName: true, lastName: true } },
                unit: { select: { unitNo: true, property: { select: { name: true } } } },
              },
            },
          },
        },
      },
    });

    return payments.map((payment) => ({
      paidOn: payment.paidOn,
      tenantName: fullName(payment.bill.lease.tenant),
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
