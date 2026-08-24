import { z } from 'zod';

import { type DatasetResult, type DatasetRow, defineDataset } from './dataset.types';

/**
 * A stand-in dataset for tests, shaped like a real one: a name to read, a date
 * to sort, two money columns to total, and a count.
 */
export const fixtureDataset = defineDataset({
  id: 'fixture',
  title: 'Fixture Rows',
  summary: 'Test rows.',
  paramsDoc: 'none',
  params: z.object({}),
  columns: [
    { id: 'tenantName', header: 'Tenant', kind: 'text' },
    { id: 'dueDate', header: 'Due Date', kind: 'date' },
    { id: 'daysOverdue', header: 'Days Overdue', kind: 'number' },
    { id: 'amount', header: 'Amount', kind: 'money' },
    { id: 'balance', header: 'Balance', kind: 'money' },
    { id: 'share', header: 'Share', kind: 'percent' },
  ],
  defaultColumns: ['tenantName', 'dueDate', 'balance'],
  describe: () => ['test rows'],
  fetch: () => Promise.resolve([]),
});

export function fixtureRow(overrides: Partial<DatasetRow> = {}): DatasetRow {
  return {
    tenantName: 'Maria Santos',
    dueDate: new Date('2026-07-05T00:00:00.000Z'),
    daysOverdue: 42,
    amount: 12500,
    balance: 12500,
    share: 0.25,
    ...overrides,
  };
}

export function fixtureResult(
  rows: DatasetRow[],
  truncated = false,
  applied: string[] = ['test rows'],
): DatasetResult {
  return { dataset: fixtureDataset, rows, truncated, applied };
}
