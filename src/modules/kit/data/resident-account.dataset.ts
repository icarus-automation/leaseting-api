import { z } from 'zod';

import { CONFIRMED_PAYMENT_WHERE } from '../../bills/confirmed-payment.const';
import { fetchOutstandingBills } from '../../reports/receivables.query';
import {
  billTypeLabel,
  fullName,
  paymentMethodWithDestination,
} from '../../reports/report-format.util';
import { formatValue } from './dataset-format.util';
import { nameWhere, searchSchema } from './dataset-search.util';
import { dateSchema, defineDataset, resolveAsOf } from './dataset.types';

const params = z.object({
  asOf: dateSchema,
  search: searchSchema,
});

export const residentAccountDataset = defineDataset({
  id: 'resident_account',
  title: 'Tenant Balance and Payment History',
  summary:
    'One named tenant\'s exact current balance and recent confirmed payment history, including ' +
    'the unit, payment amounts, dates, bill due dates and methods. Use only when a tenant is named.',
  paramsDoc: 'search (tenant name, required), asOf (yyyy-mm-dd, defaults to today)',
  params,
  columns: [
    { id: 'residentName', header: 'Tenant', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'balanceAsOf', header: 'Balance As Of', kind: 'date' },
    { id: 'currentBalance', header: 'Current Balance', kind: 'money' },
    { id: 'paidOn', header: 'Paid On', kind: 'date' },
    { id: 'paymentAmount', header: 'Payment', kind: 'money' },
    { id: 'billType', header: 'For', kind: 'text' },
    { id: 'billDueDate', header: 'Bill Due Date', kind: 'date' },
    { id: 'method', header: 'Method', kind: 'text' },
    { id: 'referenceNo', header: 'Reference', kind: 'text' },
  ],
  defaultColumns: [
    'residentName',
    'unitNo',
    'currentBalance',
    'paidOn',
    'paymentAmount',
    'billType',
    'billDueDate',
    'method',
  ],

  describe: (filters) => [
    'current balance and confirmed payment history',
    `as of ${formatValue(resolveAsOf(filters.asOf), 'date')}`,
    filters.search ? `tenant matching "${filters.search}"` : 'no tenant name supplied',
  ],

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    if (!filters.search) return [];

    const asOf = resolveAsOf(filters.asOf);
    const candidates = await client.resident.findMany({
      where: propertyScope.residentWhere({ organizationId, ...nameWhere(filters.search) }),
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      take: 10,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        leases: {
          where: propertyScope.leaseWhere(),
          orderBy: { startDate: 'desc' },
          take: 10,
          select: {
            startDate: true,
            endDate: true,
            terminatedAt: true,
            unit: { select: { unitNo: true, property: { select: { name: true } } } },
          },
        },
      },
    });
    const resident = pickResident(candidates, filters.search);
    if (!resident) return [];

    const [outstanding, payments] = await Promise.all([
      fetchOutstandingBills(client, { organizationId, asOf, residentId: resident.id, propertyScope }),
      client.payment.findMany({
        where: propertyScope.paymentWhere({
          organizationId,
          paidOn: { lte: asOf },
          ...CONFIRMED_PAYMENT_WHERE,
          bill: { residentId: resident.id },
        }),
        orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }],
        take: limit,
        select: {
          amount: true,
          paidOn: true,
          method: true,
          destination: { select: { displayName: true } },
          referenceNo: true,
          bill: { select: { type: true, dueDate: true } },
        },
      }),
    ]);

    const balance = outstanding.reduce(
      (total, bill) => total + bill.amount.minus(bill.paid).toNumber(),
      0,
    );
    const lease =
      resident.leases.find(
        (candidate) =>
          candidate.terminatedAt === null &&
          candidate.startDate <= asOf &&
          candidate.endDate >= asOf,
      ) ?? resident.leases[0];
    const identity = {
      residentName: fullName(resident),
      propertyName: lease?.unit.property.name ?? null,
      unitNo: lease?.unit.unitNo ?? null,
    };

    if (payments.length === 0) {
      return [
        {
          ...identity,
          balanceAsOf: asOf,
          currentBalance: balance,
          paidOn: null,
          paymentAmount: null,
          billType: null,
          billDueDate: null,
          method: null,
          referenceNo: null,
        },
      ];
    }

    return payments.map((payment, index) => ({
      ...identity,
      balanceAsOf: index === 0 ? asOf : null,
      currentBalance: index === 0 ? balance : null,
      paidOn: payment.paidOn,
      paymentAmount: payment.amount.toNumber(),
      billType: billTypeLabel(payment.bill.type),
      billDueDate: payment.bill.dueDate,
      method: paymentMethodWithDestination(payment.method, payment.destination?.displayName),
      referenceNo: payment.referenceNo,
    }));
  },
});

function pickResident<
  T extends { firstName: string; lastName: string },
>(candidates: T[], search: string): T | null {
  const wanted = normalizeName(search);
  return (
    candidates.find((candidate) => normalizeName(fullName(candidate)) === wanted) ??
    (candidates.length === 1 ? candidates[0] : null)
  );
}

function normalizeName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}
