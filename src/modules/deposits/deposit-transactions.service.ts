import { BadRequestException, Injectable } from '@nestjs/common';
import { DepositTransactionType, Prisma } from '@prisma/client';

import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { dateOnlyToday } from '../../common/utils/date.util';
import { billLabel } from '../bills/bill-type-labels.const';
import { depositEffect, depositTotals } from './deposit-ledger';
import { toDay } from './deposits.service';
import { DepositTransactionsQueryDTO } from './dto/deposit-transactions-query.dto';

/** The longest range one run covers, so a report stays a page and not an export of everything. */
const MAX_RANGE_DAYS = 366;
const DAY_MS = 86_400_000;

export interface DepositTransactionReportRow {
  id: string;
  occurredOn: string;
  type: DepositTransactionType;
  amount: string;
  /** What it did to the held balance: positive adds, negative takes away. */
  effect: string;
  /** On a reversal: the type of the transaction it undid. */
  reversedType: DepositTransactionType | null;
  /** True once a void has reversed this transaction. */
  isReversed: boolean;
  leaseId: string;
  residentId: string;
  residentName: string;
  propertyId: string;
  propertyName: string;
  unitNo: string;
  /** The deposit bill a hold came from, or the bill an application paid. */
  bill: { id: string; label: string } | null;
  note: string | null;
  referenceNo: string | null;
  createdByName: string | null;
}

export interface DepositTransactionsReport {
  from: string;
  to: string;
  /** Newest first. */
  rows: DepositTransactionReportRow[];
  /** Reversals net against what they undid, as on the Deposits held report. */
  totals: { count: number; received: string; applied: string; refunded: string; netChange: string };
}

const TRANSACTION_SELECT = {
  id: true,
  type: true,
  amount: true,
  occurredOn: true,
  note: true,
  referenceNo: true,
  createdByName: true,
  bill: { select: { id: true, type: true, chargeName: true } },
  reversedTransaction: { select: { type: true } },
  reversal: { select: { id: true } },
  ledger: {
    select: {
      leaseId: true,
      lease: {
        select: {
          resident: { select: { id: true, firstName: true, lastName: true } },
          unit: { select: { unitNo: true, property: { select: { id: true, name: true } } } },
        },
      },
    },
  },
} satisfies Prisma.DepositTransactionSelect;

type TransactionRow = Prisma.DepositTransactionGetPayload<{ select: typeof TRANSACTION_SELECT }>;

/**
 * Reports › Deposits Held › Transactions: every deposit movement in a date range, within
 * the caller's properties. Read-only; deposits move on the lease page.
 */
@Injectable()
export class DepositTransactionsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async getReport(query: DepositTransactionsQueryDTO): Promise<DepositTransactionsReport> {
    const { from, to } = resolveRange(query);
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);

    const transactions = await this.tenantPrisma.client.depositTransaction.findMany({
      where: {
        occurredOn: { gte: from, lte: to },
        ledger: { lease: scope.leaseWhere(query.propertyId ? { unit: { propertyId: query.propertyId } } : {}) },
      },
      select: TRANSACTION_SELECT,
      orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }],
    });

    const totals = depositTotals(
      transactions.map((row) => ({ type: row.type, amount: row.amount, reversedType: row.reversedTransaction?.type ?? null })),
    );
    return {
      from: toDay(from),
      to: toDay(to),
      rows: transactions.map(toReportRow),
      totals: {
        count: transactions.length,
        received: totals.held.toFixed(2),
        applied: totals.applied.toFixed(2),
        refunded: totals.refunded.toFixed(2),
        netChange: totals.balance.toFixed(2),
      },
    };
  }
}

/** The range asked for: this month to date when left out, never backwards and at most a year. */
export function resolveRange(query: Pick<DepositTransactionsQueryDTO, 'from' | 'to'>): { from: Date; to: Date } {
  const today = dateOnlyToday();
  const from = query.from
    ? new Date(query.from.slice(0, 10))
    : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const to = query.to ? new Date(query.to.slice(0, 10)) : today;
  if (from > to) throw new BadRequestException('The start of the range must fall on or before its end.');
  if ((to.getTime() - from.getTime()) / DAY_MS >= MAX_RANGE_DAYS) {
    throw new BadRequestException('Pick a range of one year or less.');
  }
  return { from, to };
}

function toReportRow(row: TransactionRow): DepositTransactionReportRow {
  const reversedType = row.reversedTransaction?.type ?? null;
  const { lease } = row.ledger;
  return {
    id: row.id,
    occurredOn: toDay(row.occurredOn),
    type: row.type,
    amount: row.amount.toFixed(2),
    effect: depositEffect(row.type, row.amount, reversedType).toFixed(2),
    reversedType,
    isReversed: row.reversal !== null,
    leaseId: row.ledger.leaseId,
    residentId: lease.resident.id,
    residentName: `${lease.resident.firstName} ${lease.resident.lastName}`.trim(),
    propertyId: lease.unit.property.id,
    propertyName: lease.unit.property.name,
    unitNo: lease.unit.unitNo,
    bill: row.bill ? { id: row.bill.id, label: billLabel(row.bill) } : null,
    note: row.note,
    referenceNo: row.referenceNo,
    createdByName: row.createdByName,
  };
}
