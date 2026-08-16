import { Prisma } from '@prisma/client';

import { RevenueBasis } from './dto/revenue-by-tenant-query.dto';

/** One transaction line: a bill on the BILLED basis, a payment on COLLECTED. */
export interface RevenueRow {
  /** Bill id or payment id — unique within the report, used as the track key. */
  id: string;
  /** yyyy-MM-dd. Due date on BILLED, paid-on date on COLLECTED. */
  date: string;
  /** Bill type on BILLED ("Rent"), payment method on COLLECTED ("GCash"). */
  kind: string;
  memo: string;
  /** e.g. "Unit 3B · Sunrise Tower". */
  unitLabel: string;
  amount: string;
  /** BILLED only — how much of this bill has been settled, and what remains. */
  paid: string | null;
  balance: string | null;
  /** COLLECTED only — the payment's reference number, when one was recorded. */
  referenceNo: string | null;
}

/** Rows for one tenant, with their subtotals. */
export interface RevenueTenantGroup {
  tenantId: string;
  tenantName: string;
  rows: RevenueRow[];
  subtotal: string;
  /** BILLED only. */
  subtotalPaid: string | null;
  subtotalBalance: string | null;
}

export interface RevenueByTenantReport {
  basis: RevenueBasis;
  /** Resolved window, echoed back so the client can label the printout. */
  from: string;
  to: string;
  groups: RevenueTenantGroup[];
  total: string;
  /** BILLED only. */
  totalPaid: string | null;
  totalBalance: string | null;
  rowCount: number;
}

/** A row plus the tenant it belongs to, before grouping. */
export interface TenantRow {
  tenantId: string;
  tenantName: string;
  row: RevenueRow;
}

/**
 * Groups rows under their tenant and totals each group.
 *
 * Groups are ordered by tenant name and rows by date within a group, so the
 * report reads the same on every run — a report whose row order drifts between
 * two identical exports is one nobody can reconcile against.
 */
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

/** Grand totals across every group. */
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

/** Date ascending; id breaks ties so same-day rows never swap between runs. */
function compareRows(a: RevenueRow, b: RevenueRow): number {
  return a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date);
}

function sumColumn(rows: RevenueRow[], column: 'amount' | 'paid' | 'balance'): string {
  return rows
    .reduce((acc, row) => acc.plus(new Prisma.Decimal(row[column] ?? 0)), new Prisma.Decimal(0))
    .toFixed(2);
}
