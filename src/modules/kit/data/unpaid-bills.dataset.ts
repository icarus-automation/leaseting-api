import { z } from 'zod';

import { daysBetweenUtc } from '../../../common/utils/date.util';
import { fetchOutstandingBills } from '../../reports/receivables.query';
import { billTypeLabel } from '../../reports/report-format.util';
import { formatValue, toNumber } from './dataset-format.util';
import { matchesName, searchSchema } from './dataset-search.util';
import { dateSchema, defineDataset, flagSchema, idSchema, resolveAsOf } from './dataset.types';

const params = z.object({
  asOf: dateSchema,
  propertyId: idSchema,
  tenantId: idSchema,
  search: searchSchema,
  /** "who is more than a month late" — 30, not a separate dataset. */
  minDaysOverdue: z.coerce.number().int().min(0).optional().catch(undefined),
  /**
   * Drop bills that are not yet due.
   *
   * The dataset is "money owed", which includes rent raised ahead of its due
   * date — correct for a statement, wrong for a chase list, and the reason a
   * collection PDF once carried a row reading "-20 days overdue". Set it when
   * the request is about lateness rather than about balances.
   */
  overdueOnly: flagSchema,
});

/**
 * Money owed, worst first.
 *
 * Reads through the same query as the AR aging report, so a balance Kit prints
 * and a balance the Reports screen shows are the same number by construction.
 */
export const unpaidBillsDataset = defineDataset({
  id: 'unpaid_bills',
  title: 'Unpaid Bills',
  summary:
    'Every bill still carrying a balance, with the tenant, unit, due date, amount paid so ' +
    'far and how many days overdue it is. Use for chasing payments, collection lists, ' +
    'overdue reports, "who owes us money", "who is late", and for the balance that goes ' +
    'into a demand letter or notice addressed to one named tenant.',
  paramsDoc:
    'asOf (yyyy-mm-dd, defaults to today), propertyId, tenantId, ' +
    'search (tenant name, e.g. "Maria Santos"), minDaysOverdue (integer), ' +
    'overdueOnly (true to drop bills not yet due)',
  params,
  columns: [
    { id: 'tenantName', header: 'Tenant', kind: 'text' },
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
  defaultColumns: ['tenantName', 'contactNo', 'unitNo', 'dueDate', 'daysOverdue', 'balance'],

  describe: (filters) =>
    [
      'bills with a balance outstanding',
      `as of ${formatValue(resolveAsOf(filters.asOf), 'date')}`,
      filters.search ? `tenant matching "${filters.search}"` : null,
      filters.overdueOnly ? 'past their due date only' : null,
      filters.minDaysOverdue !== undefined
        ? `at least ${filters.minDaysOverdue} days overdue`
        : null,
      filters.propertyId ? 'one property' : null,
      filters.tenantId ? 'one tenant' : null,
    ].filter((phrase) => phrase !== null),

  async fetch(client, filters, limit) {
    const asOf = resolveAsOf(filters.asOf);
    const bills = await fetchOutstandingBills(client, {
      asOf,
      propertyId: filters.propertyId,
      tenantId: filters.tenantId,
    });

    return bills
      .map((bill) => ({
        tenantName: bill.tenantName,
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
      }))
      .filter(
        (row) =>
          row.daysOverdue >= (filters.minDaysOverdue ?? Number.NEGATIVE_INFINITY) &&
          (!filters.overdueOnly || row.daysOverdue > 0) &&
          matchesName(row.tenantName, filters.search),
      )
      // Oldest debt first: the list exists to be worked from the top down.
      .sort((a, b) => b.daysOverdue - a.daysOverdue)
      .slice(0, limit);
  },
});
