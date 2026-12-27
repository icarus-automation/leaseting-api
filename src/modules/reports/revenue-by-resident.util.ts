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
  /** How many rows the tenant has. A summary counts them here and leaves `rows` empty. */
  rowCount: number;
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

/** A line of the report and the tenant it belongs to. */
export interface ResidentRow {
  residentId: string;
  row: RevenueRow;
}

/** What one tenant's lines add up to, worked out in Postgres. */
export interface ResidentSubtotal {
  residentId: string;
  residentName: string;
  rowCount: number;
  amount: string;
  /** Null on the collected basis, which has no paid or balance columns. */
  paid: string | null;
  balance: string | null;
}

export interface ResidentLines {
  rows: ResidentRow[];
  /** One for every tenant with a line, whether or not `rows` holds the lines. */
  subtotals: ResidentSubtotal[];
}

export function groupByResident({ rows, subtotals }: ResidentLines): RevenueResidentGroup[] {
  const rowsByResident = new Map<string, RevenueRow[]>(subtotals.map(({ residentId }) => [residentId, []]));
  for (const { residentId, row } of rows) rowsByResident.get(residentId)?.push(row);

  return subtotals
    .map((subtotal) => ({
      residentId: subtotal.residentId,
      residentName: subtotal.residentName,
      rowCount: subtotal.rowCount,
      rows: (rowsByResident.get(subtotal.residentId) ?? []).sort(compareRows),
      subtotal: subtotal.amount,
      subtotalPaid: subtotal.paid,
      subtotalBalance: subtotal.balance,
    }))
    .sort((a, b) => a.residentName.localeCompare(b.residentName) || a.residentId.localeCompare(b.residentId));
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
    rowCount: groups.reduce((count, group) => count + group.rowCount, 0),
  };
}

function compareRows(a: RevenueRow, b: RevenueRow): number {
  return a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date);
}
