import { BillStatus, MaintenanceRequestStatus, ParkingShiftStatus, PaymentSubmissionStatus, Prisma, PropertyMode } from '@prisma/client';

import type { TenantClient } from '../../../core/database/tenant-context';
import { billBalance } from '../../bills/bill-balance';
import { SYSTEM_CANCELLER } from '../../bills/bill-cancellation';
import { billLabel } from '../../bills/bill-type-labels.const';
import { billSourceUnitWhere } from '../../bills/bill-source';
import { addDaysUtc, diffDaysUtc } from '../../bills/billing-period.util';
import { CONFIRMED_PAYMENT_WHERE } from '../../bills/confirmed-payment.const';
import { activeLeaseFilter } from '../../leases/lease-filters.util';
import { resolveUnitDisplay } from '../../properties/unit-status.util';
import { DEFAULT_BRIEF_SETTINGS, localClock, localDay } from '../schedule/brief-schedule';
import { buildPropertyAttention } from './attention-items';
import { loadBillUnits, loadResidentNames, loadUnits } from './attention-lookups';
import type { AttentionItem, PropertyAttention } from './attention.types';

/** Bills due within this many days, today included, are "due soon". */
export const DUE_SOON_DAYS = 3;
/** Leases ending within this many days are listed. */
export const LEASE_ENDING_DAYS = 30;
/** An open work order not started after this many days is overdue. */
export const OPEN_UNSTARTED_DAYS = 3;
/** A work order in progress this many days is overdue. */
export const IN_PROGRESS_DAYS = 7;
/** Bills cancelled within this many days, today included, are listed, so a weekend's show on Monday. */
export const RECENT_CANCELLATION_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;
const ZERO = new Prisma.Decimal(0);

export interface AttentionProperty {
  id: string;
  name: string;
  mode: PropertyMode;
}

/** When the query runs: `today` is the organization's local date at UTC midnight. */
export interface AttentionClock {
  today: Date;
  now: Date;
  /** The organization's IANA time zone, for the day a timestamp falls on. Asia/Manila when left out. */
  timeZone?: string;
}

export interface VacancyCount {
  vacant: number;
  total: number;
}

/**
 * What needs attention today at each property, read with the same filters as
 * the Bills, Payment submissions, Work Orders, Leases and Parking pages. One
 * query per record type covers every property passed in.
 */
export async function loadAttention(
  client: TenantClient,
  properties: readonly AttentionProperty[],
  clock: AttentionClock,
): Promise<PropertyAttention[]> {
  if (properties.length === 0) return [];
  const propertyIds = properties.map((property) => property.id);

  const [bills, submissions, workOrders, leases, shifts, cancellations, vacancy] = await Promise.all([
    loadBillItems(client, propertyIds, clock.today),
    loadPaymentReviewItems(client, propertyIds, clock),
    loadWorkOrderItems(client, propertyIds, clock.now),
    loadLeaseItems(client, propertyIds, clock.today),
    loadShiftItems(client, propertyIds),
    loadCancelledBillItems(client, propertyIds, clock),
    loadVacancy(client, properties, clock.today),
  ]);
  const items = [...bills, ...submissions, ...workOrders, ...leases, ...shifts, ...cancellations];

  return properties.map((property) =>
    buildPropertyAttention({
      property,
      date: clock.today.toISOString().slice(0, 10),
      items: items.filter((item) => item.propertyId === property.id),
      vacancy: vacancy.get(property.id) ?? { vacant: 0, total: 0 },
    }),
  );
}

/** Unpaid bills past due, or due within DUE_SOON_DAYS: the Bills page's Overdue and Unpaid views. */
async function loadBillItems(client: TenantClient, propertyIds: string[], today: Date): Promise<AttentionItem[]> {
  const bills = await client.bill.findMany({
    where: {
      AND: [
        // overdueBillFilter, widened to the next DUE_SOON_DAYS: the bill is split by due date below.
        { status: BillStatus.UNPAID, dueDate: { lte: addDaysUtc(today, DUE_SOON_DAYS) } },
        billSourceUnitWhere({ propertyId: { in: propertyIds } }),
      ],
    },
    select: {
      id: true,
      type: true,
      chargeName: true,
      amount: true,
      dueDate: true,
      residentId: true,
      leaseId: true,
      ownershipId: true,
    },
  });
  const [paymentsOf, unitOf, residentNameOf] = await Promise.all([
    loadConfirmedPayments(client, bills),
    loadBillUnits(client, bills),
    loadResidentNames(client, bills),
  ]);

  return bills.flatMap((bill) => {
    const { balance } = billBalance({ amount: bill.amount, payments: paymentsOf(bill) });
    if (balance.isZero()) return [];
    const unit = unitOf(bill);
    const common = {
      billLabel: billLabel(bill),
      unitNo: unit.unitNo,
      residentName: residentNameOf(bill),
      balance: balance.toFixed(2),
      dueDate: isoDate(bill.dueDate),
    };
    const overdue = bill.dueDate < today;
    return [
      {
        key: `bill:${bill.id}`,
        kind: overdue ? 'overdue_bill' : 'bill_due_soon',
        propertyId: unit.propertyId,
        priority: 0,
        title: `${common.billLabel} · Unit ${common.unitNo} · ${common.residentName}`,
        link: { type: 'bill', id: bill.id },
        facts: overdue
          ? { kind: 'overdue_bill', ...common, daysOverdue: diffDaysUtc(bill.dueDate, today) }
          : { kind: 'bill_due_soon', ...common, daysUntilDue: diffDaysUtc(today, bill.dueDate) },
      } satisfies AttentionItem,
    ];
  });
}

/** Every confirmed payment on the bills, by bill. */
async function loadConfirmedPayments(
  client: TenantClient,
  bills: readonly { id: string }[],
): Promise<(bill: { id: string }) => { amount: Prisma.Decimal }[]> {
  if (bills.length === 0) return () => [];
  const payments = await client.payment.findMany({
    where: { ...CONFIRMED_PAYMENT_WHERE, billId: { in: bills.map((bill) => bill.id) } },
    select: { billId: true, amount: true },
  });
  const byBill = new Map<string, typeof payments>();
  for (const payment of payments) {
    const known = byBill.get(payment.billId);
    if (known) known.push(payment);
    else byBill.set(payment.billId, [payment]);
  }
  return ({ id }) => byBill.get(id) ?? [];
}

/** Proofs of payment tenants sent that no one has approved or rejected yet. */
async function loadPaymentReviewItems(
  client: TenantClient,
  propertyIds: string[],
  clock: AttentionClock,
): Promise<AttentionItem[]> {
  const submissions = await client.paymentSubmission.findMany({
    where: {
      status: PaymentSubmissionStatus.PENDING_REVIEW,
      bill: billSourceUnitWhere({ propertyId: { in: propertyIds } }),
    },
    select: {
      id: true,
      amount: true,
      paidOn: true,
      createdAt: true,
      residentId: true,
      billId: true,
    },
  });
  if (submissions.length === 0) return [];

  const bills = await client.bill.findMany({
    where: { id: { in: submissions.map((submission) => submission.billId) } },
    select: { id: true, type: true, chargeName: true, leaseId: true, ownershipId: true },
  });
  const billById = new Map(bills.map((bill) => [bill.id, bill]));
  const [unitOf, residentNameOf] = await Promise.all([
    loadBillUnits(client, bills),
    loadResidentNames(client, submissions),
  ]);

  return submissions.flatMap((submission) => {
    const bill = billById.get(submission.billId);
    if (!bill) return [];
    const unit = unitOf(bill);
    const residentName = residentNameOf(submission);
    return {
      key: `payment_submission:${submission.id}`,
      kind: 'payment_review',
      propertyId: unit.propertyId,
      priority: 0,
      title: `Payment from ${residentName} · Unit ${unit.unitNo}`,
      link: { type: 'payment_submission', id: submission.id },
      facts: {
        kind: 'payment_review',
        billLabel: billLabel(bill),
        unitNo: unit.unitNo,
        residentName,
        amount: submission.amount.toFixed(2),
        paidOn: isoDate(submission.paidOn),
        daysWaiting: wholeDaysSince(submission.createdAt, clock.now),
      },
    } satisfies AttentionItem;
  });
}

/**
 * Work orders that need a push: reopened by the tenant after a fix (urgent),
 * open OPEN_UNSTARTED_DAYS days without being started, or in progress
 * IN_PROGRESS_DAYS days. Ages are whole days of elapsed time.
 */
async function loadWorkOrderItems(client: TenantClient, propertyIds: string[], now: Date): Promise<AttentionItem[]> {
  const unstartedBefore = new Date(now.getTime() - OPEN_UNSTARTED_DAYS * DAY_MS);
  const startedBefore = new Date(now.getTime() - IN_PROGRESS_DAYS * DAY_MS);
  const requests = await client.maintenanceRequest.findMany({
    where: {
      unit: { propertyId: { in: propertyIds } },
      OR: [
        {
          status: { in: [MaintenanceRequestStatus.OPEN, MaintenanceRequestStatus.IN_PROGRESS] },
          reopenedByResident: true,
          reopenedAt: { not: null },
        },
        { status: MaintenanceRequestStatus.OPEN, startedAt: null, createdAt: { lte: unstartedBefore } },
        { status: MaintenanceRequestStatus.IN_PROGRESS, startedAt: { lte: startedBefore } },
      ],
    },
    select: {
      id: true,
      title: true,
      status: true,
      createdAt: true,
      startedAt: true,
      reopenedAt: true,
      reopenedByResident: true,
      residentId: true,
      unitId: true,
    },
  });
  const [unitOf, residentNameOf] = await Promise.all([
    loadUnits(client, requests),
    loadResidentNames(client, requests),
  ]);

  return requests.map((request) => {
    const unit = unitOf(request);
    const reason =
      request.reopenedByResident && request.reopenedAt
        ? 'reopened'
        : request.status === MaintenanceRequestStatus.OPEN
          ? 'not_started'
          : 'in_progress_long';
    const since = { reopened: request.reopenedAt, not_started: request.createdAt, in_progress_long: request.startedAt }[
      reason
    ];
    return {
      key: `work_order:${request.id}`,
      kind: 'work_order',
      propertyId: unit.propertyId,
      priority: 0,
      title: `${request.title} · Unit ${unit.unitNo}`,
      link: { type: 'work_order', id: request.id },
      facts: {
        kind: 'work_order',
        requestTitle: request.title,
        unitNo: unit.unitNo,
        residentName: residentNameOf(request),
        reason,
        days: since ? wholeDaysSince(since, now) : 0,
      },
    };
  });
}

/** Active leases ending within LEASE_ENDING_DAYS, as the Kit lease-expiry check reads them. */
async function loadLeaseItems(client: TenantClient, propertyIds: string[], today: Date): Promise<AttentionItem[]> {
  const leases = await client.lease.findMany({
    where: {
      ...activeLeaseFilter(today),
      endDate: { gte: today, lte: addDaysUtc(today, LEASE_ENDING_DAYS) },
      unit: { propertyId: { in: propertyIds } },
    },
    select: {
      id: true,
      endDate: true,
      residentId: true,
      unitId: true,
    },
  });
  const [unitOf, residentNameOf] = await Promise.all([loadUnits(client, leases), loadResidentNames(client, leases)]);

  return leases.map((lease) => {
    const unit = unitOf(lease);
    const residentName = residentNameOf(lease);
    return {
      key: `lease:${lease.id}`,
      kind: 'lease_ending',
      propertyId: unit.propertyId,
      priority: 0,
      title: `Lease · Unit ${unit.unitNo} · ${residentName}`,
      link: { type: 'lease', id: lease.id },
      facts: {
        kind: 'lease_ending',
        unitNo: unit.unitNo,
        residentName,
        endDate: isoDate(lease.endDate),
        daysLeft: diffDaysUtc(today, lease.endDate),
      },
    };
  });
}

/**
 * Each terminal's last ended shift, when it is not verified yet or its cash
 * did not match. A terminal no longer in use still shows a shift waiting to
 * be verified, but not an old variance.
 */
async function loadShiftItems(client: TenantClient, propertyIds: string[]): Promise<AttentionItem[]> {
  const terminals = await client.parkingTerminal.findMany({
    where: { propertyId: { in: propertyIds } },
    select: { id: true, name: true, isActive: true, propertyId: true },
  });
  const lastShifts = await loadLastEndedShifts(client, terminals);

  return terminals.flatMap((terminal) => {
    const shift = lastShifts.get(terminal.id);
    if (!shift) return [];
    const verified = shift.status === ParkingShiftStatus.CONFIRMED;
    const variance = shift.declaredCash ? shift.declaredCash.minus(shift.expectedCash ?? ZERO) : null;
    const receivedVariance = shift.receivedCash ? shift.receivedCash.minus(shift.declaredCash ?? ZERO) : null;
    const mismatched = Boolean(variance && !variance.isZero()) || Boolean(receivedVariance && !receivedVariance.isZero());
    if (verified && !(mismatched && terminal.isActive)) return [];

    return [
      {
        key: `parking_shift:${shift.id}`,
        kind: 'parking_shift',
        propertyId: terminal.propertyId,
        priority: 0,
        title: `${terminal.name} shift · ${shift.attendant.name}`,
        link: { type: 'parking_shift', id: shift.id },
        facts: {
          kind: 'parking_shift',
          terminalName: terminal.name,
          attendantName: shift.attendant.name,
          verified,
          variance: variance?.toFixed(2) ?? null,
          receivedVariance: receivedVariance?.toFixed(2) ?? null,
        },
      } satisfies AttentionItem,
    ];
  });
}

/**
 * Each terminal's last ended shift, by terminal. A nested `take: 1` would load every shift the
 * terminals ever had, because Prisma applies it after reading them.
 */
async function loadLastEndedShifts(client: TenantClient, terminals: readonly { id: string }[]) {
  const ended = { status: { not: ParkingShiftStatus.OPEN } };
  const latest =
    terminals.length === 0
      ? []
      : await client.parkingShift.groupBy({
          by: ['terminalId'],
          where: { ...ended, terminalId: { in: terminals.map((terminal) => terminal.id) } },
          _max: { openedAt: true },
        });
  const shifts =
    latest.length === 0
      ? []
      : await client.parkingShift.findMany({
          where: {
            ...ended,
            OR: latest.flatMap(({ terminalId, _max }) => (_max.openedAt ? { terminalId, openedAt: _max.openedAt } : [])),
          },
          orderBy: { id: 'asc' },
          select: {
            id: true,
            terminalId: true,
            status: true,
            expectedCash: true,
            declaredCash: true,
            receivedCash: true,
            attendant: { select: { name: true } },
          },
        });
  return new Map(shifts.map((shift) => [shift.terminalId, shift]));
}

/**
 * Bills cancelled on the last RECENT_CANCELLATION_DAYS local days, by staff with Cancel
 * bills or by parking pass billing (a month the pass no longer needed): the Bills page's
 * Cancelled view.
 */
async function loadCancelledBillItems(
  client: TenantClient,
  propertyIds: string[],
  clock: AttentionClock,
): Promise<AttentionItem[]> {
  const timeZone = clock.timeZone ?? DEFAULT_BRIEF_SETTINGS.timeZone;
  const firstDay = addDaysUtc(clock.today, -(RECENT_CANCELLATION_DAYS - 1));
  const bills = await client.bill.findMany({
    where: {
      AND: [
        // A day of slack either side of the local window; the exact local day is checked below.
        { status: BillStatus.CANCELLED, cancelledAt: { gte: addDaysUtc(firstDay, -1), lte: clock.now } },
        billSourceUnitWhere({ propertyId: { in: propertyIds } }),
      ],
    },
    select: {
      id: true,
      type: true,
      chargeName: true,
      amount: true,
      dueDate: true,
      cancelledAt: true,
      cancellationReason: true,
      cancelledByName: true,
      residentId: true,
      leaseId: true,
      ownershipId: true,
    },
  });
  const [unitOf, residentNameOf] = await Promise.all([loadBillUnits(client, bills), loadResidentNames(client, bills)]);

  return bills.flatMap((bill) => {
    if (!bill.cancelledAt) return [];
    const cancelledOn = localDay(localClock(bill.cancelledAt, timeZone));
    if (cancelledOn < firstDay || cancelledOn > clock.today) return [];
    const unit = unitOf(bill);
    const label = billLabel(bill);
    const residentName = residentNameOf(bill);
    return [
      {
        key: `bill_cancelled:${bill.id}`,
        kind: 'bill_cancelled',
        propertyId: unit.propertyId,
        priority: 0,
        title: `${label} · Unit ${unit.unitNo} · ${residentName}`,
        link: { type: 'bill', id: bill.id },
        facts: {
          kind: 'bill_cancelled',
          billLabel: label,
          unitNo: unit.unitNo,
          residentName,
          amount: bill.amount.toFixed(2),
          dueDate: isoDate(bill.dueDate),
          cancelledOn: isoDate(cancelledOn),
          daysAgo: diffDaysUtc(cancelledOn, clock.today),
          reason: bill.cancellationReason ?? '',
          cancelledBy: bill.cancelledByName ?? SYSTEM_CANCELLER,
        },
      } satisfies AttentionItem,
    ];
  });
}

/** Vacant units as the Properties page counts them: a rental with no active lease, a condo unit not sold. */
async function loadVacancy(
  client: TenantClient,
  properties: readonly AttentionProperty[],
  today: Date,
): Promise<Map<string, VacancyCount>> {
  const listed = { propertyId: { in: properties.map((property) => property.id) }, isArchived: false };
  const [units, leases, ownerships] = await Promise.all([
    client.unit.findMany({ where: listed, select: { id: true, propertyId: true } }),
    client.lease.findMany({ where: { ...activeLeaseFilter(today), unit: listed }, select: { unitId: true } }),
    client.unitOwnership.findMany({ where: { endDate: null, unit: listed }, select: { unitId: true } }),
  ]);
  const leased = new Set(leases.map((lease) => lease.unitId));
  const owned = new Set(ownerships.map((ownership) => ownership.unitId));
  const modes = new Map(properties.map((property) => [property.id, property.mode]));
  const counts = new Map<string, VacancyCount>();
  for (const unit of units) {
    const mode = modes.get(unit.propertyId) ?? PropertyMode.RENTAL;
    const state = resolveUnitDisplay(mode, leased.has(unit.id) ? [{ bills: [] }] : [], owned.has(unit.id) ? {} : null);
    const count = counts.get(unit.propertyId) ?? { vacant: 0, total: 0 };
    count.total += 1;
    if (state.status === 'VACANT' || state.status === 'AVAILABLE') count.vacant += 1;
    counts.set(unit.propertyId, count);
  }
  return counts;
}

function wholeDaysSince(from: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY_MS));
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
