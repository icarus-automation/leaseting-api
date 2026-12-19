import { BillStatus, DepositTransactionType, Prisma } from '@prisma/client';
import { z } from 'zod';

import { dateOnlyToday } from '../../../common/utils/date.util';
import { billLabel } from '../../bills/bill-type-labels.const';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../../bills/confirmed-payment.const';
import { type DepositLeaseStatus, depositTotals, leaseStatusOn } from '../../deposits/deposit-ledger';
import { fullName } from '../../reports/report-format.util';
import { formatValue, toNumber } from './dataset-format.util';
import {
  type DatasetRow,
  defineDataset,
  flagSchema,
  idSchema,
  residentIdsSchema,
  residentsPhrase,
} from './dataset.types';
import { leaseEntity, tenantEntity, withEntities } from './kit-entity';

/** Deposit movements written into one row's history, newest first. */
const HISTORY_MAX = 8;
const NOTE_MAX = 60;
const UNIT_MAX = 40;

const statusSchema = z.enum(['active', 'ended', 'all']).default('all').catch('all');
type StatusFilter = z.infer<typeof statusSchema>;

const STATUS_PHRASE: Record<StatusFilter, string> = {
  active: 'current and upcoming leases',
  ended: 'leases that have ended or been terminated',
  all: 'current and past leases',
};

const LEASE_STATUS_LABELS: Record<DepositLeaseStatus, string> = {
  UPCOMING: 'Upcoming',
  ACTIVE: 'Active',
  ENDED: 'Ended',
  TERMINATED: 'Terminated',
};

const params = z.object({
  status: statusSchema,
  heldOnly: flagSchema,
  unit: z.string().trim().min(1).max(UNIT_MAX).optional().catch(undefined),
  propertyId: idSchema,
  residentIds: residentIdsSchema,
});

const TRANSACTION_SELECT = {
  type: true,
  amount: true,
  occurredOn: true,
  note: true,
  bill: { select: { type: true, chargeName: true } },
  reversedTransaction: { select: { type: true } },
  reversal: { select: { id: true } },
} satisfies Prisma.DepositTransactionSelect;

type DepositMovement = Prisma.DepositTransactionGetPayload<{ select: typeof TRANSACTION_SELECT }>;

const LEASE_SELECT = {
  id: true,
  startDate: true,
  endDate: true,
  terminatedAt: true,
  resident: { select: { id: true, firstName: true, lastName: true } },
  unit: { select: { unitNo: true, property: { select: { name: true } } } },
  depositLedger: {
    select: {
      heldBalance: true,
      transactions: { orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }], select: TRANSACTION_SELECT },
    },
  },
  bills: {
    where: { isDeposit: true, status: BillStatus.UNPAID },
    select: { amount: true, payments: CONFIRMED_PAYMENT_AMOUNT_SELECT },
  },
} satisfies Prisma.LeaseSelect;

type DepositLease = Prisma.LeaseGetPayload<{ select: typeof LEASE_SELECT }>;

/**
 * Refundable deposits per lease, read from the deposit ledgers. Ended and
 * terminated leases are in by default: money held for a tenant who moved out
 * is still owed to them until it is refunded or applied.
 */
export const depositsDataset = defineDataset({
  id: 'deposits',
  permission: 'payments:view',
  title: 'Deposits',
  summary:
    'Refundable deposits per lease: what was received, applied to bills and refunded, what is held now, ' +
    "any deposit billed but not paid yet, the lease's status and the deposit history. Ended and terminated " +
    'leases are included, so a tenant who moved out with money still held shows here. Use for "how much ' +
    'deposit do we hold for X", "was the deposit applied to a bill", "who moved out with a deposit to refund".',
  paramsDoc:
    'status (active | ended | all, default all), heldOnly (true for leases still holding money), ' +
    'unit (unit number), property (property name), search (tenant name)',
  byResident: true,
  params,
  columns: [
    { id: 'residentName', header: 'Tenant', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'unitNo', header: 'Unit', kind: 'text' },
    { id: 'leaseStatus', header: 'Lease', kind: 'text', hint: 'Active, Upcoming, Ended or Terminated' },
    { id: 'leaseEnd', header: 'Lease End', kind: 'date', hint: 'the termination date for a terminated lease' },
    { id: 'received', header: 'Received', kind: 'money', hint: 'deposit payments confirmed, less voided ones' },
    { id: 'appliedToBills', header: 'Applied to Bills', kind: 'money' },
    { id: 'refunded', header: 'Refunded', kind: 'money' },
    { id: 'heldNow', header: 'Held Now', kind: 'money', hint: 'still held for the tenant: refundable or to apply' },
    { id: 'pendingDeposit', header: 'Deposit Still Owed', kind: 'money', hint: 'billed, not paid yet, so not held' },
    { id: 'lastActivityOn', header: 'Last Activity', kind: 'date' },
    { id: 'history', header: 'Deposit History', kind: 'text', hint: 'newest first' },
  ],
  defaultColumns: ['residentName', 'unitNo', 'leaseStatus', 'received', 'appliedToBills', 'refunded', 'heldNow'],

  describe: (filters) =>
    [
      STATUS_PHRASE[filters.status],
      filters.heldOnly ? 'still holding a deposit only' : null,
      filters.unit ? `unit ${filters.unit}` : null,
      filters.propertyId ? 'one property' : null,
      residentsPhrase(filters.residentIds),
    ].filter((phrase) => phrase !== null),

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const today = dateOnlyToday();
    const leases = await client.lease.findMany({
      where: propertyScope.leaseWhere({
        organizationId,
        AND: [statusWhere(filters.status, today), historyWhere(filters.heldOnly === true)],
        ...unitWhere(filters.unit, filters.propertyId),
        ...(filters.residentIds ? { residentId: { in: filters.residentIds } } : {}),
      }),
      orderBy: [{ endDate: 'desc' }, { id: 'asc' }],
      take: limit,
      select: LEASE_SELECT,
    });

    return leases
      .map((lease) => depositRow(lease, today))
      .sort(
        (a, b) =>
          Number(b.heldNow) - Number(a.heldNow) ||
          Number(b.pendingDeposit) - Number(a.pendingDeposit) ||
          String(a.propertyName).localeCompare(String(b.propertyName)) ||
          String(a.unitNo).localeCompare(String(b.unitNo), undefined, { numeric: true }),
      );
  },
});

function statusWhere(status: StatusFilter, today: Date): Prisma.LeaseWhereInput {
  switch (status) {
    case 'active':
      return { terminatedAt: null, endDate: { gte: today } };
    case 'ended':
      return { OR: [{ terminatedAt: { not: null } }, { endDate: { lt: today } }] };
    case 'all':
      return {};
  }
}

/** Leases that ever had a deposit: a ledger, or a deposit bill not cancelled. */
function historyWhere(heldOnly: boolean): Prisma.LeaseWhereInput {
  if (heldOnly) return { depositLedger: { heldBalance: { gt: 0 } } };
  return {
    OR: [
      { depositLedger: { isNot: null } },
      { bills: { some: { isDeposit: true, status: { not: BillStatus.CANCELLED } } } },
    ],
  };
}

function unitWhere(unitNo: string | undefined, propertyId: string | undefined): Prisma.LeaseWhereInput {
  if (!unitNo && !propertyId) return {};
  return {
    unit: {
      ...(unitNo ? { unitNo: { equals: unitNo.replace(/^unit\s+/i, ''), mode: 'insensitive' } } : {}),
      ...(propertyId ? { propertyId } : {}),
    },
  };
}

function depositRow(lease: DepositLease, today: Date): DatasetRow {
  const movements = lease.depositLedger?.transactions ?? [];
  const totals = depositTotals(
    movements.map((row) => ({ type: row.type, amount: row.amount, reversedType: row.reversedTransaction?.type ?? null })),
  );
  const pending = lease.bills.reduce((total, bill) => {
    const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
    const balance = bill.amount.minus(paid);
    return balance.greaterThan(0) ? total.plus(balance) : total;
  }, new Prisma.Decimal(0));
  const residentName = fullName(lease.resident);

  return withEntities(
    {
      residentName,
      propertyName: lease.unit.property.name,
      unitNo: lease.unit.unitNo,
      leaseStatus: LEASE_STATUS_LABELS[leaseStatusOn(lease, today)],
      leaseEnd: lease.terminatedAt ?? lease.endDate,
      received: toNumber(totals.held),
      appliedToBills: toNumber(totals.applied),
      refunded: toNumber(totals.refunded),
      heldNow: toNumber(lease.depositLedger?.heldBalance ?? new Prisma.Decimal(0)),
      pendingDeposit: toNumber(pending),
      lastActivityOn: movements[0]?.occurredOn ?? null,
      history: historyText(movements),
    },
    [
      leaseEntity({ ...lease, unitNo: lease.unit.unitNo, residentName, today }),
      tenantEntity({ id: lease.resident.id, name: residentName, unitNo: lease.unit.unitNo }),
    ],
  );
}

/** The ledger in a line Kit can read: "Dec 1, 2026: applied ₱5,000.00 to Rent; …". */
export function historyText(movements: readonly DepositMovement[]): string | null {
  if (movements.length === 0) return null;
  const shown = movements.slice(0, HISTORY_MAX).map((movement) => {
    const voided = movement.reversal ? ' (later voided)' : '';
    return `${formatValue(movement.occurredOn, 'date')}: ${movementText(movement)}${voided}`;
  });
  const earlier = movements.length - shown.length;
  return [...shown, ...(earlier > 0 ? [`${earlier} earlier`] : [])].join('; ');
}

function movementText(movement: DepositMovement): string {
  const amount = formatValue(toNumber(movement.amount), 'money');
  switch (movement.type) {
    case DepositTransactionType.HOLD:
      return `received ${amount}`;
    case DepositTransactionType.APPLY_TO_BILL:
      return `applied ${amount}${movement.bill ? ` to ${billLabel(movement.bill)}` : ' to a bill'}`;
    case DepositTransactionType.REFUND:
      return `refunded ${amount}${noteText(movement.note)}`;
    case DepositTransactionType.REVERSAL:
      return movement.reversedTransaction?.type === DepositTransactionType.HOLD
        ? `deposit payment of ${amount} voided`
        : `application of ${amount} voided, back in the deposit`;
  }
}

function noteText(note: string | null): string {
  const text = note?.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return ` (${text.length > NOTE_MAX ? `${text.slice(0, NOTE_MAX - 1).trimEnd()}…` : text})`;
}
