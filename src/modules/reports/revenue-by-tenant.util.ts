import { Prisma } from '@prisma/client';

import { RevenueBasis } from './dto/revenue-by-tenant-query.dto';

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

export interface RevenueTenantGroup {
  tenantId: string;
  tenantName: string;
  rows: RevenueRow[];
  subtotal: string;
  subtotalPaid: string | null;
  subtotalBalance: string | null;
}

export interface RevenueByTenantReport {
  basis: RevenueBasis;
  from: string;
  to: string;
  groups: RevenueTenantGroup[];
  total: string;
  totalPaid: string | null;
  totalBalance: string | null;
  rowCount: number;
}

export interface TenantRow {
  tenantId: string;
  tenantName: string;
  row: RevenueRow;
}

export function groupByTenant(rows: TenantRow[], basis: RevenueBasis): RevenueByTenantReport['groups'] {
  const accrual = basis === RevenueBasis.BILLED;
  const groups = new Map<string, { tenantName: string; rows: RevenueRow[] }>();

  for (const { tenantId, tenantName, row } of rows) {
    const group = groups.get(tenantId) ?? { tenantName, rows: [] };
    group.rows.push(row);
    groups.set(tenantId, group);
  }

  return [...groups.entries()]
    .map(([tenantId, group]) => {
      const sorted = [...group.rows].sort(compareRows);
      return {
        tenantId,
        tenantName: group.tenantName,
        rows: sorted,
        subtotal: sumColumn(sorted, 'amount'),
        subtotalPaid: accrual ? sumColumn(sorted, 'paid') : null,
        subtotalBalance: accrual ? sumColumn(sorted, 'balance') : null,
      };
    })
    .sort((a, b) => a.tenantName.localeCompare(b.tenantName));
}

export function totalsOf(
  groups: RevenueByTenantReport['groups'],
  basis: RevenueBasis,
): Pick<RevenueByTenantReport, 'total' | 'totalPaid' | 'totalBalance' | 'rowCount'> {
  const accrual = basis === RevenueBasis.BILLED;
  const sum = (pick: (group: RevenueTenantGroup) => string | null) =>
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
