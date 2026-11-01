import { Prisma } from '@prisma/client';

import { RevenueBasis } from './dto/revenue-by-resident-query.dto';

export interface RevenueRow {
  id: string;
  date: string;
  kind: string;
  memo: string;
  unitLabel: string;
  amount: string;
  paid: string | null;
  balance: string | null;
  referenceNo: string | null;
}

export interface RevenueResidentGroup {
  residentId: string;
  residentName: string;
  rows: RevenueRow[];
  subtotal: string;
  subtotalPaid: string | null;
  subtotalBalance: string | null;
}

export interface RevenueByResidentReport {
  basis: RevenueBasis;
  from: string;
  to: string;
  groups: RevenueResidentGroup[];
  total: string;
  totalPaid: string | null;
  totalBalance: string | null;
  rowCount: number;
}

export interface ResidentRow {
  residentId: string;
  residentName: string;
  row: RevenueRow;
}

export function groupByResident(rows: ResidentRow[], basis: RevenueBasis): RevenueByResidentReport['groups'] {
  const accrual = basis === RevenueBasis.BILLED;
  const groups = new Map<string, { residentName: string; rows: RevenueRow[] }>();

  for (const { residentId, residentName, row } of rows) {
    const group = groups.get(residentId) ?? { residentName, rows: [] };
    group.rows.push(row);
    groups.set(residentId, group);
  }

  return [...groups.entries()]
    .map(([residentId, group]) => {
      const sorted = [...group.rows].sort(compareRows);
      return {
        residentId,
        residentName: group.residentName,
        rows: sorted,
        subtotal: sumColumn(sorted, 'amount'),
        subtotalPaid: accrual ? sumColumn(sorted, 'paid') : null,
        subtotalBalance: accrual ? sumColumn(sorted, 'balance') : null,
      };
    })
    .sort((a, b) => a.residentName.localeCompare(b.residentName));
}

export function totalsOf(
  groups: RevenueByResidentReport['groups'],
  basis: RevenueBasis,
): Pick<RevenueByResidentReport, 'total' | 'totalPaid' | 'totalBalance' | 'rowCount'> {
  const accrual = basis === RevenueBasis.BILLED;
  const sum = (pick: (group: RevenueResidentGroup) => string | null) =>
    groups
      .reduce((acc, group) => acc.plus(new Prisma.Decimal(pick(group) ?? 0)), new Prisma.Decimal(0))
      .toFixed(2);

  return {
    total: sum((group) => group.subtotal),
    totalPaid: accrual ? sum((group) => group.subtotalPaid) : null,
    totalBalance: accrual ? sum((group) => group.subtotalBalance) : null,
    rowCount: groups.reduce((count, group) => count + group.rows.length, 0),
  };
}

function compareRows(a: RevenueRow, b: RevenueRow): number {
  return a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date);
}

function sumColumn(rows: RevenueRow[], column: 'amount' | 'paid' | 'balance'): string {
  return rows
    .reduce((acc, row) => acc.plus(new Prisma.Decimal(row[column] ?? 0)), new Prisma.Decimal(0))
    .toFixed(2);
}
