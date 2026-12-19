import { z } from 'zod';

import type { PropertyScope } from '../../../core/auth/property-scope';
import type { TenantClient } from '../../../core/database/tenant-context';
import { CONFIRMED_PAYMENT_WHERE } from '../../bills/confirmed-payment.const';
import { fetchOutstandingBills } from '../../reports/receivables.query';
import { fullName, paymentMethodWithDestination } from '../../reports/report-format.util';
import { formatValue, kitBillLabel } from './dataset-format.util';
import { billEntity, tenantEntity, withEntities } from './kit-entity';
import {
  type DatasetRow,
  dateSchema,
  defineDataset,
  residentIdsSchema,
  residentsPhrase,
  resolveAsOf,
} from './dataset.types';

const params = z.object({
  asOf: dateSchema,
  residentIds: residentIdsSchema,
});

const LEASE_LOOKBACK = 10;

interface AccountQuery {
  client: TenantClient;
  organizationId: string;
  propertyScope: PropertyScope;
  asOf: Date;
  limit: number;
}

export const residentAccountDataset = defineDataset({
  id: 'resident_account',
  title: 'Tenant Balance and Payment History',
  summary:
    'One named tenant\'s exact current balance and recent confirmed payment history, including ' +
    'the unit, payment amounts, dates, bill due dates and methods. Use only when a tenant is named. ' +
    'For what their deposit holds now, use deposits.',
  paramsDoc: 'search (tenant name, required), asOf (yyyy-mm-dd, defaults to today)',
  byResident: true,
  params,
  columns: [
    { id: 'residentName', header: 'Tenant', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'balanceAsOf', header: 'Balance As Of', kind: 'date' },
    { id: 'currentBalance', header: 'Current Balance', kind: 'money' },
    { id: 'paidOn', header: 'Paid On', kind: 'date' },
    { id: 'paymentAmount', header: 'Payment', kind: 'money' },
    {
      id: 'billType',
      header: 'For',
      kind: 'text',
      hint: 'the bill paid; a refundable deposit is held for the tenant, not earned or owed once paid',
    },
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
    residentsPhrase(filters.residentIds) ?? 'no tenant named',
  ],

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    if (!filters.residentIds) return [];

    const residents = await client.resident.findMany({
      where: propertyScope.residentWhere({ organizationId, id: { in: filters.residentIds } }),
      select: {
        id: true,
        firstName: true,
        lastName: true,
        leases: {
          where: propertyScope.leaseWhere(),
          orderBy: { startDate: 'desc' },
          take: LEASE_LOOKBACK,
          select: {
            startDate: true,
            endDate: true,
            terminatedAt: true,
            unit: { select: { unitNo: true, property: { select: { name: true } } } },
          },
        },
      },
    });

    // Keep the order the tenants were named in.
    const order = new Map(filters.residentIds.map((id, index) => [id, index]));
    residents.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

    // Each tenant gets an even share of the rows, so the first one named cannot crowd out the rest.
    const query: AccountQuery = {
      client,
      organizationId,
      propertyScope,
      asOf: resolveAsOf(filters.asOf),
      limit: Math.max(1, Math.floor(limit / Math.max(1, residents.length))),
    };
    const accounts = await Promise.all(residents.map((resident) => accountRows(query, resident)));
    return accounts.flat().slice(0, limit);
  },
});

type AccountResident = {
  id: string;
  firstName: string;
  lastName: string;
  leases: {
    startDate: Date;
    endDate: Date;
    terminatedAt: Date | null;
    unit: { unitNo: string; property: { name: string } };
  }[];
};

/** One tenant's balance on the first row, then their payments newest first. */
async function accountRows(query: AccountQuery, resident: AccountResident): Promise<DatasetRow[]> {
  const { client, organizationId, propertyScope, asOf, limit } = query;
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
        bill: { select: { type: true, chargeName: true, isDeposit: true, dueDate: true } },
      },
    }),
  ]);

  const balance = outstanding.reduce((total, bill) => total + bill.amount.minus(bill.paid).toNumber(), 0);
  const lease =
    resident.leases.find(
      (candidate) =>
        candidate.terminatedAt === null && candidate.startDate <= asOf && candidate.endDate >= asOf,
    ) ?? resident.leases[0];
  const identity = {
    residentName: fullName(resident),
    propertyName: lease?.unit.property.name ?? null,
    unitNo: lease?.unit.unitNo ?? null,
  };

  // The tenant, then the bills they still owe, oldest due first, ride on their first row.
  const entities = [
    tenantEntity({ id: resident.id, name: identity.residentName, unitNo: identity.unitNo }),
    ...[...outstanding]
      .sort((left, right) => left.dueDate.getTime() - right.dueDate.getTime())
      .map((bill) => billEntity({ id: bill.billId, ...bill, amount: bill.amount.minus(bill.paid), paid: false, asOf })),
  ];

  if (payments.length === 0) {
    return [
      withEntities({
        ...identity,
        balanceAsOf: asOf,
        currentBalance: balance,
        paidOn: null,
        paymentAmount: null,
        billType: null,
        billDueDate: null,
        method: null,
        referenceNo: null,
      }, entities),
    ];
  }

  const rows: DatasetRow[] = payments.map((payment, index) => ({
    ...identity,
    balanceAsOf: index === 0 ? asOf : null,
    currentBalance: index === 0 ? balance : null,
    paidOn: payment.paidOn,
    paymentAmount: payment.amount.toNumber(),
    billType: kitBillLabel(payment.bill),
    billDueDate: payment.bill.dueDate,
    method: paymentMethodWithDestination(payment.method, payment.destination?.displayName),
    referenceNo: payment.referenceNo,
  }));
  withEntities(rows[0], entities);
  return rows;
}
