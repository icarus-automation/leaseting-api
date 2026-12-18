import { z } from 'zod';

import { daysBetweenUtc } from '../../../common/utils/date.util';
import { fetchOutstandingBills } from '../../reports/receivables.query';
import { billTypeLabel } from '../../reports/report-format.util';
import { formatValue, toNumber } from './dataset-format.util';
import { billEntity, tenantEntity, withEntities } from './kit-entity';
import {
  dateSchema,
  defineDataset,
  flagSchema,
  idSchema,
  residentIdsSchema,
  residentsPhrase,
  resolveAsOf,
} from './dataset.types';

const params = z.object({
  asOf: dateSchema,
  propertyId: idSchema,
  residentIds: residentIdsSchema,
  minDaysOverdue: z.coerce.number().int().min(0).optional().catch(undefined),
  overdueOnly: flagSchema,
});

export const unpaidBillsDataset = defineDataset({
  id: 'unpaid_bills',
  title: 'Unpaid Bills',
  summary:
    'Every bill still carrying a balance, with the tenant, unit, due date, amount paid so ' +
    'far and how many days overdue it is. Use for chasing payments, collection lists, ' +
    'overdue reports, "who owes us money", "who is late", and for the balance that goes ' +
    'into a demand letter or notice addressed to one named tenant.',
  paramsDoc:
    'asOf (yyyy-mm-dd, defaults to today), property (property name), ' +
    'search (tenant name, e.g. "Maria Santos"), minDaysOverdue (integer), ' +
    'overdueOnly (true to drop bills not yet due)',
  byResident: true,
  params,
  columns: [
    { id: 'residentName', header: 'Tenant', kind: 'text' },
    { id: 'contactNo', header: 'Contact', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'billType', header: 'Bill', kind: 'text' },
    { id: 'dueDate', header: 'Due Date', kind: 'date' },
    { id: 'daysOverdue', header: 'Days Overdue', kind: 'number', hint: 'negative when not yet due' },
    { id: 'amount', header: 'Amount', kind: 'money' },
    { id: 'paid', header: 'Paid', kind: 'money' },
    { id: 'balance', header: 'Balance', kind: 'money' },
    { id: 'notes', header: 'Notes', kind: 'text' },
  ],
  defaultColumns: ['residentName', 'contactNo', 'unitNo', 'dueDate', 'daysOverdue', 'balance'],

  describe: (filters) =>
    [
      'bills with a balance outstanding',
      `as of ${formatValue(resolveAsOf(filters.asOf), 'date')}`,
      filters.overdueOnly ? 'past their due date only' : null,
      filters.minDaysOverdue !== undefined
        ? `at least ${filters.minDaysOverdue} days overdue`
        : null,
      filters.propertyId ? 'one property' : null,
      residentsPhrase(filters.residentIds),
    ].filter((phrase) => phrase !== null),

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const asOf = resolveAsOf(filters.asOf);
    const bills = await fetchOutstandingBills(client, {
      organizationId,
      asOf,
      propertyId: filters.propertyId,
      residentIds: filters.residentIds,
      propertyScope,
    });

    return bills
      .map((bill) =>
        withEntities(
          {
            residentName: bill.residentName,
            contactNo: bill.contactNo,
            propertyName: bill.propertyName,
            unitNo: bill.unitNo,
            billType: billTypeLabel(bill.type),
            dueDate: bill.dueDate,
            daysOverdue: daysBetweenUtc(bill.dueDate, asOf),
            amount: toNumber(bill.amount),
            paid: toNumber(bill.paid),
            balance: toNumber(bill.amount.minus(bill.paid)),
            notes: bill.notes,
          },
          [
            billEntity({ id: bill.billId, ...bill, amount: bill.amount.minus(bill.paid), paid: false, asOf }),
            tenantEntity({ id: bill.residentId, name: bill.residentName, unitNo: bill.unitNo }),
          ],
        ),
      )
      .filter(
        (row) =>
          row.daysOverdue >= (filters.minDaysOverdue ?? Number.NEGATIVE_INFINITY) &&
          (!filters.overdueOnly || row.daysOverdue > 0),
      )
      .sort((a, b) => b.daysOverdue - a.daysOverdue)
      .slice(0, limit);
  },
});
