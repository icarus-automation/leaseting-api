import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { daysBetweenUtc } from '../../../common/utils/date.util';
import { fetchOutstandingBills } from '../../reports/receivables.query';
import { formatValue } from './dataset-format.util';
import { dateSchema, defineDataset, idSchema, resolveAsOf } from './dataset.types';

const params = z.object({
  asOf: dateSchema,
  propertyId: idSchema,
});

export const outstandingBalanceDataset = defineDataset({
  id: 'outstanding_balance',
  title: 'Outstanding Balance',
  summary:
    'An exact organization-wide outstanding balance with the number of open bills and affected ' +
    'tenants. Use for "what is our total outstanding balance" and other balance totals.',
  paramsDoc: 'asOf (yyyy-mm-dd, defaults to today), property (property name)',
  params,
  columns: [
    { id: 'asOf', header: 'As Of', kind: 'date' },
    { id: 'residentCount', header: 'Tenants', kind: 'number' },
    { id: 'billCount', header: 'Open Bills', kind: 'number' },
    { id: 'balance', header: 'Outstanding Balance', kind: 'money' },
    { id: 'oldestDueDate', header: 'Oldest Due Date', kind: 'date' },
    { id: 'oldestDaysOverdue', header: 'Oldest Days Overdue', kind: 'number' },
  ],
  defaultColumns: [
    'asOf',
    'residentCount',
    'billCount',
    'balance',
    'oldestDueDate',
    'oldestDaysOverdue',
  ],

  describe: (filters) => [
    'total balance still outstanding',
    `as of ${formatValue(resolveAsOf(filters.asOf), 'date')}`,
    filters.propertyId ? 'one property' : 'all properties',
  ],

  async fetch({ client, organizationId, propertyScope }, filters) {
    const asOf = resolveAsOf(filters.asOf);
    const bills = await fetchOutstandingBills(client, {
      organizationId,
      asOf,
      propertyId: filters.propertyId,
      propertyScope,
    });

    let balance = new Prisma.Decimal(0);
    let oldestDueDate: Date | null = null;
    const residentIds = new Set<string>();

    for (const bill of bills) {
      balance = balance.plus(bill.amount.minus(bill.paid));
      residentIds.add(bill.residentId);
      if (oldestDueDate === null || bill.dueDate < oldestDueDate) oldestDueDate = bill.dueDate;
    }

    return [
      {
        asOf,
        residentCount: residentIds.size,
        billCount: bills.length,
        balance: balance.toNumber(),
        oldestDueDate,
        oldestDaysOverdue:
          oldestDueDate === null ? null : Math.max(0, daysBetweenUtc(oldestDueDate, asOf)),
      },
    ];
  },
});
