import { BadRequestException, ConflictException, InternalServerErrorException } from '@nestjs/common';
import { BillStatus, BillType, Prisma } from '@prisma/client';

import { dateOnlyToday, manilaDay } from '../../common/utils/date.util';
import {
  NOT_CANCELLED,
  PASS_BILL_CANCEL_REASONS,
  PassBillCancelReason,
  cancelBillRecord,
} from '../bills/bill-cancellation';
import { BillSourceColumns, leaseBillSource, ownershipBillSource } from '../bills/bill-source';
import { CONFIRMED_PAYMENT_WHERE } from '../bills/confirmed-payment.const';
import {
  OpenPassMonthBill,
  PassBillTerms,
  PassBillingState,
  billForPeriod,
  isPaidAtCounter,
  passBillLabel,
  passBillTerms,
  passMonthsToRaise,
  settledPassPeriod,
  utcDay,
} from './parking-pass.util';

/**
 * Parking pass billing runs on events, plus a daily catch-up (ParkingPassBillingRunService)
 * for months that come due with nobody touching the pass. Selling, renewing, paying a pass
 * bill, voiding that payment, ending the pass, and turning auto-renew on or off all call
 * {@link syncParkingPassBills} in their own transaction.
 *
 * A linked, open, auto-renew pass has its next month waiting as a PARKING_PASS bill, and
 * every later month gets its own bill once it is due, whether or not the months before it
 * were paid. Ending the pass, paying a month at the counter, or turning auto-renew off
 * cancels the bills that event makes unwanted: the bill stays on record as cancelled,
 * with the reason and when. A bill with payments (even voided ones) or a submission is
 * never cancelled by the system; it stays open and reads as needing review.
 */

type Tx = Prisma.TransactionClient;

export const NO_PASS_PRICE = 'This vehicle type has no monthly pass price at this property.';

const billingPassSelect = {
  id: true,
  organizationId: true,
  propertyId: true,
  vehicleTypeId: true,
  plateDisplay: true,
  paidUntil: true,
  autoRenew: true,
  endedAt: true,
  lease: { select: { id: true, residentId: true, terminatedAt: true, endDate: true } },
  ownership: { select: { id: true, residentId: true, endDate: true } },
  property: { select: { parkingPassSettings: { select: { graceDays: true } } } },
} satisfies Prisma.ParkingPassSelect;

export type BillingPass = Prisma.ParkingPassGetPayload<{ select: typeof billingPassSelect }>;

/** What happened to the pass's bills in one sync. */
export interface PassBillSync {
  createdBillIds: string[];
  cancelledBillIds: string[];
  /** Open bills the event wanted cancelled that payments or a submission keep. */
  keptBillIds: string[];
}

/**
 * The change behind a sync, when it decides more than "raise the missing months". A sale,
 * a bill payment, and the daily catch-up pass none, so they never cancel a bill.
 */
export type PassBillEvent =
  /** The pass ended today: months starting after today are cancelled, months already due stay. */
  | { kind: 'ended' }
  /** A counter renewal paid the month `periodStart` is in: only that month's bill is cancelled. */
  | { kind: 'paid-at-counter'; periodStart: Date }
  /** A bill whose own month the counter had sold was paid, so its money bought this later month. */
  | { kind: 'paid-by-other-bill'; periodStart: Date }
  /**
   * A backdated renewal started a lapsed pass over on `periodStart`: the months the daily run
   * had billed after it, on the old anchor day, are cancelled. The new run bills its own.
   */
  | { kind: 'started-over'; periodStart: Date }
  /** Auto-renew went off: a month not yet due is cancelled, months already due stay. */
  | { kind: 'auto-renew-off' }
  /** Auto-renew came back on: billing starts at the current month, not the ones it was off for. */
  | { kind: 'auto-renew-on' }
  /** A bill payment was voided: a later month not yet due is cancelled, so one bill waits again. */
  | { kind: 'payment-voided'; reopenedBillId: string };

/** The bill whose settlement changed, as the payment path already read it. */
export interface SettlementBill {
  id: string;
  type: BillType;
  parkingPassId: string | null;
}

/**
 * Locks the pass's open bills, then the pass, so a renewal, a bill payment, and an admin
 * change on one pass take turns. Bill payment paths lock their bill first, so every path
 * takes bills before the pass and none can wait on the other in a cycle.
 */
export async function lockParkingPass(tx: Tx, passId: string): Promise<void> {
  // ids are TEXT (Prisma String @default(uuid())), not Postgres uuid.
  await tx.$executeRaw`SELECT 1 FROM bills WHERE parking_pass_id = ${passId} AND status = 'UNPAID' FOR UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM parking_passes WHERE id = ${passId} FOR UPDATE`;
}

export async function findBillingPass(tx: Tx, passId: string): Promise<BillingPass> {
  return tx.parkingPass.findUniqueOrThrow({ where: { id: passId }, select: billingPassSelect });
}

/**
 * The anchor day of the pass's current run of months: the one its latest paid month used.
 * Voiding that month falls back to the month before it. A pass is always sold with a
 * payment, so the paid-through day is only a fallback.
 */
export async function findPassAnchorDay(tx: Tx, passId: string, paidUntil: Date): Promise<number> {
  const latest = await tx.parkingPassPayment.findFirst({
    where: { passId },
    orderBy: [{ periodEnd: 'desc' }, { createdAt: 'desc' }],
    select: { anchorDay: true },
  });
  return latest?.anchorDay ?? utcDay(paidUntil).getUTCDate();
}

/**
 * The paid months and the bills that are not cancelled, which place every month of the
 * pass, plus the open bills among them with whether anything was paid or submitted on them.
 */
async function loadPassBilling(
  tx: Tx,
  pass: Pick<BillingPass, 'id' | 'paidUntil' | 'property'>,
): Promise<{ state: PassBillingState; open: OpenPassMonthBill[] }> {
  const paid = await tx.parkingPassPayment.findMany({
    where: { passId: pass.id },
    orderBy: { createdAt: 'asc' },
    select: { periodStart: true, periodEnd: true, anchorDay: true, billId: true },
  });
  const bills = await tx.bill.findMany({
    where: { parkingPassId: pass.id, ...NOT_CANCELLED },
    select: {
      id: true,
      status: true,
      billingPeriod: true,
      dueDate: true,
      _count: { select: { payments: true, submissions: true } },
    },
  });
  const placed = bills.flatMap((bill) => (bill.billingPeriod ? [{ ...bill, billingPeriod: bill.billingPeriod }] : []));
  return {
    state: {
      paidUntil: pass.paidUntil,
      graceDays: pass.property.parkingPassSettings?.graceDays ?? 0,
      paid,
      bills: placed.map(({ id, billingPeriod }) => ({ id, billingPeriod })),
    },
    open: placed
      .filter((bill) => bill.status === BillStatus.UNPAID)
      .sort((a, b) => a.billingPeriod.getTime() - b.billingPeriod.getTime())
      .map(({ id, billingPeriod, dueDate, _count }) => ({
        id,
        billingPeriod,
        dueDate,
        hasActivity: _count.payments > 0 || _count.submissions > 0,
      })),
  };
}

/**
 * The resident and source a pass bill is raised under, or null when the pass is not
 * linked or its lease or ownership did not cover `day`. A lease covers through its end
 * date, or until the day it was terminated; an ownership ends on its transfer date.
 */
export function passBillSource(
  pass: Pick<BillingPass, 'lease' | 'ownership'>,
  day: Date,
): BillSourceColumns | null {
  const on = utcDay(day);
  if (pass.lease) {
    const { terminatedAt, endDate } = pass.lease;
    const terminated = terminatedAt !== null && manilaDay(terminatedAt).getTime() <= on.getTime();
    return !terminated && utcDay(endDate).getTime() >= on.getTime() ? leaseBillSource(pass.lease) : null;
  }
  if (pass.ownership) {
    const open = pass.ownership.endDate === null || utcDay(pass.ownership.endDate).getTime() > on.getTime();
    return open ? ownershipBillSource(pass.ownership) : null;
  }
  return null;
}

export async function findPassPrice(
  tx: Tx,
  pass: Pick<BillingPass, 'propertyId' | 'vehicleTypeId'>,
): Promise<Prisma.Decimal | null> {
  const price = await tx.parkingPassPrice.findUnique({
    where: { propertyId_vehicleTypeId: { propertyId: pass.propertyId, vehicleTypeId: pass.vehicleTypeId } },
    select: { amount: true },
  });
  return price?.amount ?? null;
}

/** For the explicit admin actions: says why the pass cannot be billed instead of skipping it. */
export async function assertPassBillable(tx: Tx, pass: BillingPass, today: Date): Promise<void> {
  if (!pass.lease && !pass.ownership) {
    throw new BadRequestException('Only a pass linked to a lease or an ownership gets bills.');
  }
  if (!passBillSource(pass, today)) {
    throw new BadRequestException('The linked lease or ownership has ended, so this pass cannot be billed.');
  }
  if (!(await findPassPrice(tx, pass))) throw new BadRequestException(NO_PASS_PRICE);
}

/** The open bills `event` makes unwanted, before payments or submissions are considered. */
function unwantedBills(
  event: PassBillEvent,
  open: readonly OpenPassMonthBill[],
  state: PassBillingState,
  today: Date,
): { bills: OpenPassMonthBill[]; reason: PassBillCancelReason } | null {
  const day = utcDay(today).getTime();
  switch (event.kind) {
    case 'ended':
      return {
        bills: open.filter((bill) => utcDay(bill.billingPeriod).getTime() > day),
        reason: PASS_BILL_CANCEL_REASONS.passEnded,
      };
    case 'paid-at-counter':
    case 'paid-by-other-bill': {
      const paidMonth = billForPeriod(open, event, state.paid);
      const { monthPaidAtCounter, monthPaidByOtherBill } = PASS_BILL_CANCEL_REASONS;
      return (
        paidMonth && {
          bills: [paidMonth],
          reason: event.kind === 'paid-at-counter' ? monthPaidAtCounter : monthPaidByOtherBill,
        }
      );
    }
    case 'started-over':
      return {
        bills: open.filter((bill) => utcDay(bill.billingPeriod).getTime() > utcDay(event.periodStart).getTime()),
        reason: PASS_BILL_CANCEL_REASONS.passStartedOver,
      };
    case 'auto-renew-off':
      return {
        bills: open.filter((bill) => utcDay(bill.dueDate).getTime() > day),
        reason: PASS_BILL_CANCEL_REASONS.autoRenewOff,
      };
    case 'payment-voided':
      return {
        bills: open.filter((bill) => bill.id !== event.reopenedBillId && utcDay(bill.dueDate).getTime() > day),
        reason: PASS_BILL_CANCEL_REASONS.paymentVoided,
      };
    case 'auto-renew-on':
      return null;
  }
}

/**
 * The months this sync raises. A pass that ends or stops renewing today still gets the
 * months that came due before the change, in case the daily catch-up had not run yet.
 */
function monthsToRaise(
  pass: Pick<BillingPass, 'autoRenew' | 'endedAt'>,
  event: PassBillEvent | undefined,
  state: PassBillingState,
  today: Date,
): PassBillTerms[] {
  const day = utcDay(today).getTime();
  const missing = passMonthsToRaise(state, today);
  switch (event?.kind) {
    case 'ended':
      return pass.autoRenew ? missing.filter((month) => month.billingPeriod.getTime() <= day) : [];
    case 'auto-renew-off':
      return missing.filter((month) => month.dueDate.getTime() <= day);
    case 'auto-renew-on':
      return missing.slice(-1);
    default:
      return pass.autoRenew && pass.endedAt === null ? missing : [];
  }
}

/**
 * Cancels the bills nobody has paid or submitted anything on, as parking pass billing
 * itself, and returns which it cancelled and which it had to keep.
 */
async function cancelPassBills(
  tx: Tx,
  bills: readonly OpenPassMonthBill[],
  reason: PassBillCancelReason,
): Promise<Pick<PassBillSync, 'cancelledBillIds' | 'keptBillIds'>> {
  const cancelledBillIds: string[] = [];
  const keptBillIds: string[] = [];
  const now = new Date();
  for (const bill of bills) {
    const cancelled = !bill.hasActivity && (await cancelBillRecord(tx, bill.id, { reason, actor: null, now }));
    (cancelled ? cancelledBillIds : keptBillIds).push(bill.id);
  }
  return { cancelledBillIds, keptBillIds };
}

/**
 * Raises `months` for the pass at today's property price, skipping a month that already
 * has a bill that is not cancelled. A month already started needs a lease or ownership
 * that covered its first day, and a month ahead one that covers today. Returns the ids of
 * the new bills.
 */
async function raisePassMonths(
  tx: Tx,
  pass: BillingPass,
  months: readonly PassBillTerms[],
  today: Date,
): Promise<string[]> {
  if (months.length === 0) return [];
  const amount = await findPassPrice(tx, pass);
  if (!amount) return [];
  const day = utcDay(today).getTime();
  const data = months.flatMap((month) => {
    const start = utcDay(month.billingPeriod).getTime();
    const source = passBillSource(pass, new Date(Math.min(start, day)));
    if (!source) return [];
    return [
      {
        organizationId: pass.organizationId,
        ...source,
        type: BillType.PARKING_PASS,
        amount,
        dueDate: month.dueDate,
        billingPeriod: month.billingPeriod,
        chargeName: passBillLabel(pass.plateDisplay),
        parkingPassId: pass.id,
      },
    ];
  });
  if (data.length === 0) return [];
  // bills_one_per_pass_period skips a month that already has a bill that is not cancelled.
  const { count } = await tx.bill.createMany({ data, skipDuplicates: true });
  if (count === 0) return [];
  const created = await tx.bill.findMany({
    where: {
      parkingPassId: pass.id,
      status: BillStatus.UNPAID,
      billingPeriod: { in: data.map((row) => row.billingPeriod) },
    },
    select: { id: true },
  });
  return created.map((bill) => bill.id);
}

/**
 * Brings the pass's bills in line with the pass after `event` (if any): cancels the bills
 * the event makes unwanted, unless payments or a submission keep them, then raises the
 * months a linked, open, auto-renew pass is missing ({@link passMonthsToRaise}). Creation
 * is idempotent: the bill is keyed on (pass, billing period) among bills that are not
 * cancelled and inserted with ON CONFLICT DO NOTHING, so a repeat never adds a second bill
 * for the same month. The caller holds the pass lock.
 */
export async function syncParkingPassBills(
  tx: Tx,
  passId: string,
  today: Date = dateOnlyToday(),
  event?: PassBillEvent,
): Promise<PassBillSync> {
  const pass = await findBillingPass(tx, passId);
  const { state, open } = await loadPassBilling(tx, pass);

  const unwanted = event ? unwantedBills(event, open, state, today) : null;
  const touched = unwanted
    ? await cancelPassBills(tx, unwanted.bills, unwanted.reason)
    : { cancelledBillIds: [], keptBillIds: [] };

  const remaining = { ...state, bills: state.bills.filter((bill) => !touched.cancelledBillIds.includes(bill.id)) };
  const createdBillIds = await raisePassMonths(tx, pass, monthsToRaise(pass, event, remaining, today), today);
  return { createdBillIds, ...touched };
}

/**
 * Raises the month after the paid-through date at today's property price, as an admin does
 * by hand. A month that already has a bill that is not cancelled keeps it.
 */
export async function createNextPassBill(tx: Tx, pass: BillingPass, today: Date): Promise<void> {
  await raisePassMonths(tx, pass, [passBillTerms(pass.paidUntil)], today);
}

/**
 * Runs when a bill becomes paid. For a PARKING_PASS bill it records the month the money
 * bought as a pass payment linked to the bill ({@link settledPassPeriod}), moves the
 * paid-through date to the end of the latest month paid, and raises the months that are
 * now missing. A bill that already has its pass payment is left alone, so settling twice
 * never adds a second month.
 */
export async function settleParkingPassBill(
  tx: Tx,
  settled: SettlementBill,
  today: Date = dateOnlyToday(),
): Promise<void> {
  if (settled.type !== BillType.PARKING_PASS || !settled.parkingPassId) return;
  const billId = settled.id;
  const bill = await tx.bill.findUniqueOrThrow({
    where: { id: billId },
    select: {
      amount: true,
      parkingPassId: true,
      billingPeriod: true,
      passPayment: { select: { id: true } },
    },
  });
  if (!bill.parkingPassId || !bill.billingPeriod || bill.passPayment) return;

  await lockParkingPass(tx, bill.parkingPassId);
  const settling = await tx.payment.findFirst({
    where: { billId, ...CONFIRMED_PAYMENT_WHERE },
    orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }],
    select: {
      paidOn: true,
      method: true,
      createdByUserId: true,
      destination: { select: { id: true, displayName: true } },
    },
  });
  if (!settling?.createdByUserId) {
    throw new InternalServerErrorException('The payment that settled this parking pass bill has no recorder.');
  }

  // Months that came due before this payment are billed first, so it buys this bill's month only.
  await syncParkingPassBills(tx, bill.parkingPassId, today);
  const pass = await findBillingPass(tx, bill.parkingPassId);
  const { state } = await loadPassBilling(tx, pass);
  const settledBill = { id: billId, billingPeriod: bill.billingPeriod };
  const period = settledPassPeriod(settledBill, state, settling.paidOn);

  await tx.parkingPassPayment.create({
    data: {
      organizationId: pass.organizationId,
      passId: pass.id,
      billId,
      amount: bill.amount,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      anchorDay: period.anchorDay,
      // Method and destination follow the bill payment; its check details stay on it.
      method: settling.method,
      destinationId: settling.destination?.id ?? null,
      destinationName: settling.destination?.displayName ?? null,
      takenById: settling.createdByUserId,
      shiftId: null,
    },
  });
  // An earlier month paid late leaves the paid-through date where it is.
  if (period.periodEnd.getTime() > pass.paidUntil.getTime()) {
    await tx.parkingPass.update({ where: { id: pass.id }, data: { paidUntil: period.periodEnd } });
  }
  const boughtLaterMonth = isPaidAtCounter(settledBill, state.paid);
  await syncParkingPassBills(
    tx,
    pass.id,
    today,
    boughtLaterMonth ? { kind: 'paid-by-other-bill', periodStart: period.periodStart } : undefined,
  );
}

/**
 * Runs when a paid bill reopens because a payment was voided. The month that payment
 * bought is taken back: its pass payment is removed, the paid-through date returns to the
 * end of the latest month still paid, and the reopened bill is owed again. A later month
 * that is not due yet is cancelled (unless payments keep it), so one bill waits again;
 * later months already due stay owed. The void is refused when the pass was renewed from
 * the end of that month, since the later month was counted from it.
 */
export async function reopenParkingPassBill(
  tx: Tx,
  reopened: SettlementBill,
  today: Date = dateOnlyToday(),
): Promise<void> {
  if (reopened.type !== BillType.PARKING_PASS || !reopened.parkingPassId) return;
  const bill = await tx.bill.findUniqueOrThrow({
    where: { id: reopened.id },
    select: {
      parkingPassId: true,
      passPayment: { select: { id: true, periodEnd: true, createdAt: true, _count: { select: { refunds: true } } } },
    },
  });
  if (!bill.parkingPassId || !bill.passPayment) return;
  const voided = bill.passPayment;

  await lockParkingPass(tx, bill.parkingPassId);
  const pass = await tx.parkingPass.findUniqueOrThrow({
    where: { id: bill.parkingPassId },
    select: { id: true, plateDisplay: true, paidUntil: true },
  });
  if (voided._count.refunds > 0) {
    throw new ConflictException(`Parking pass ${pass.plateDisplay} already refunded part of this month.`);
  }
  const renewedFromIt = await tx.parkingPassPayment.count({
    where: {
      passId: pass.id,
      periodStart: passBillTerms(voided.periodEnd).billingPeriod,
      createdAt: { gt: voided.createdAt },
    },
  });
  if (renewedFromIt > 0) {
    throw new ConflictException(
      `Parking pass ${pass.plateDisplay} was renewed after this bill was paid, so this payment cannot be voided.`,
    );
  }

  await tx.parkingPassPayment.delete({ where: { id: voided.id } });
  const latest = await tx.parkingPassPayment.aggregate({
    where: { passId: pass.id },
    _max: { periodEnd: true },
  });
  // A pass is always sold with a payment, so an earlier month is always left.
  await tx.parkingPass.update({
    where: { id: pass.id },
    data: { paidUntil: latest._max.periodEnd ?? pass.paidUntil },
  });
  await syncParkingPassBills(tx, pass.id, today, { kind: 'payment-voided', reopenedBillId: reopened.id });
}
