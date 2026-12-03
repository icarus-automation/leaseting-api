import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { dateOnlyToday } from '../../common/utils/date.util';
import { depositTotals } from './deposit-ledger';
import { toDay } from './deposits.service';
import { DepositsHeldQueryDTO } from './dto/deposits-held-query.dto';

/** Where the lease stood on the report date. */
export type DepositLeaseStatus = 'UPCOMING' | 'ACTIVE' | 'ENDED' | 'TERMINATED';

export interface DepositsHeldRow {
  leaseId: string;
  residentId: string;
  residentName: string;
  propertyId: string;
  propertyName: string;
  unitNo: string;
  leaseStatus: DepositLeaseStatus;
  held: string;
  refunded: string;
  applied: string;
  balance: string;
  lastActivityOn: string;
}

export interface DepositsHeldReport {
  asOf: string;
  rows: DepositsHeldRow[];
  totals: { leaseCount: number; held: string; refunded: string; applied: string; balance: string };
}

/**
 * Reports › Deposits Held: refundable deposits the organization still owes tenants, per
 * lease, as of a date. A liability, so it lives apart from revenue reports.
 */
@Injectable()
export class DepositsHeldService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async getReport(query: DepositsHeldQueryDTO): Promise<DepositsHeldReport> {
    const asOf = query.asOf ? new Date(query.asOf.slice(0, 10)) : dateOnlyToday();
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);

    const ledgers = await this.tenantPrisma.client.depositLedger.findMany({
      where: { lease: scope.leaseWhere(query.propertyId ? { unit: { propertyId: query.propertyId } } : {}) },
      select: {
        leaseId: true,
        lease: {
          select: {
            startDate: true,
            endDate: true,
            terminatedAt: true,
            resident: { select: { id: true, firstName: true, lastName: true } },
            unit: { select: { unitNo: true, property: { select: { id: true, name: true } } } },
          },
        },
        transactions: {
          where: { occurredOn: { lte: asOf } },
          select: { type: true, amount: true, occurredOn: true, reversedTransaction: { select: { type: true } } },
        },
      },
    });

    const rows = ledgers
      .map((ledger): DepositsHeldRow | null => {
        if (ledger.transactions.length === 0) return null;
        const totals = depositTotals(
          ledger.transactions.map((row) => ({
            type: row.type,
            amount: row.amount,
            reversedType: row.reversedTransaction?.type ?? null,
          })),
        );
        if (totals.balance.lte(0)) return null;
        const { lease } = ledger;
        const lastActivity = ledger.transactions.reduce(
          (latest, row) => (row.occurredOn > latest ? row.occurredOn : latest),
          ledger.transactions[0].occurredOn,
        );
        return {
          leaseId: ledger.leaseId,
          residentId: lease.resident.id,
          residentName: `${lease.resident.firstName} ${lease.resident.lastName}`.trim(),
          propertyId: lease.unit.property.id,
          propertyName: lease.unit.property.name,
          unitNo: lease.unit.unitNo,
          leaseStatus: leaseStatusOn(lease, asOf),
          held: totals.held.toFixed(2),
          refunded: totals.refunded.toFixed(2),
          applied: totals.applied.toFixed(2),
          balance: totals.balance.toFixed(2),
          lastActivityOn: toDay(lastActivity),
        };
      })
      .filter((row): row is DepositsHeldRow => row !== null)
      .sort(
        (a, b) =>
          a.propertyName.localeCompare(b.propertyName) ||
          a.unitNo.localeCompare(b.unitNo, undefined, { numeric: true }) ||
          a.residentName.localeCompare(b.residentName),
      );

    return { asOf: toDay(asOf), rows, totals: sumRows(rows) };
  }
}

/** Ended and terminated leases still owe their deposit until it is refunded or applied. */
export function leaseStatusOn(
  lease: { startDate: Date; endDate: Date; terminatedAt: Date | null },
  asOf: Date,
): DepositLeaseStatus {
  if (lease.terminatedAt && toDay(lease.terminatedAt) <= toDay(asOf)) return 'TERMINATED';
  if (lease.endDate < asOf) return 'ENDED';
  if (lease.startDate > asOf) return 'UPCOMING';
  return 'ACTIVE';
}

function sumRows(rows: DepositsHeldRow[]): DepositsHeldReport['totals'] {
  const sum = (pick: (row: DepositsHeldRow) => string) =>
    rows.reduce((total, row) => total.plus(pick(row)), new Prisma.Decimal(0)).toFixed(2);
  return {
    leaseCount: rows.length,
    held: sum((row) => row.held),
    refunded: sum((row) => row.refunded),
    applied: sum((row) => row.applied),
    balance: sum((row) => row.balance),
  };
}
