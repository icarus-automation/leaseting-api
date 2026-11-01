import { z } from 'zod';

import { type DatasetResult, type DatasetRow, defineDataset } from './dataset.types';

export const fixtureDataset = defineDataset({
  id: 'fixture',
  title: 'Fixture Rows',
  summary: 'Test rows.',
  paramsDoc: 'none',
  params: z.object({}),
  columns: [
    { id: 'residentName', header: 'Tenant', kind: 'text' },
    { id: 'dueDate', header: 'Due Date', kind: 'date' },
    { id: 'daysOverdue', header: 'Days Overdue', kind: 'number' },
    { id: 'amount', header: 'Amount', kind: 'money' },
    { id: 'balance', header: 'Balance', kind: 'money' },
    { id: 'share', header: 'Share', kind: 'percent' },
  ],
  defaultColumns: ['residentName', 'dueDate', 'balance'],
  describe: () => ['test rows'],
  fetch: () => Promise.resolve([]),
});

export function fixtureRow(overrides: Partial<DatasetRow> = {}): DatasetRow {
  return {
    residentName: 'Maria Santos',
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
