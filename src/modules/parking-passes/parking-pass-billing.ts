import { BadRequestException, ConflictException, InternalServerErrorException } from '@nestjs/common';
import { BillStatus, BillType, Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { BillSourceColumns, leaseBillSource, ownershipBillSource } from '../bills/bill-source';
import { CONFIRMED_PAYMENT_WHERE } from '../bills/confirmed-payment.const';
import { passBillLabel, passBillTerms, renewedPassPeriod, utcDay } from './parking-pass.util';

/**
 * Parking pass billing runs on events, never on a schedule. Selling, renewing, paying a
 * pass bill, voiding that payment, ending the pass, and turning auto-renew on or off all
 * call {@link syncParkingPassBills} in their own transaction, so a linked auto-renew pass
 * always has its next month waiting as one PARKING_PASS bill.
 *
 * "Cancelling" a pass bill deletes it, the same as deleting an unpaid bill by hand. A bill
 * with payments (even voided ones) or a submission cannot be deleted, so it stays open and
 * reads as needing review (see `passBillReviewReason`).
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
} satisfies Prisma.ParkingPassSelect;

export type BillingPass = Prisma.ParkingPassGetPayload<{ select: typeof billingPassSelect }>;

export interface PassBillSync {
  createdBillId: string | null;
  cancelledBillIds: string[];
  /** Open bills the sync wanted gone that payments or a submission keep. */
  keptBillIds: string[];
}

export interface SyncOptions {
  /** Cancel the current month's bill too, as turning auto-renew off does. */
  cancelCurrent?: boolean;
}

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
 * The resident and source a pass bill is raised under, or null when the pass is not
 * linked or its lease or ownership has ended. A lease covers through its end date; an
 * ownership ends on its transfer date.
 */
export function passBillSource(
  pass: Pick<BillingPass, 'lease' | 'ownership'>,
  today: Date,
): BillSourceColumns | null {
  const day = utcDay(today).getTime();
  if (pass.lease) {
    const open = pass.lease.terminatedAt === null && utcDay(pass.lease.endDate).getTime() >= day;
    return open ? leaseBillSource(pass.lease) : null;
  }
  if (pass.ownership) {
    const open = pass.ownership.endDate === null || utcDay(pass.ownership.endDate).getTime() > day;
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

/**
 * Brings the pass's open bills in line with the pass:
 * - an open bill for a month already paid, or any open bill once the pass has ended, is cancelled;
 * - a linked, open, auto-renew pass gets its next month's bill if it has none.
 * Creation is idempotent: the bill is keyed on (pass, billing period) and inserted with
 * ON CONFLICT DO NOTHING, so a repeat never adds a second bill for the same month. A pass
 * whose lease or ownership has ended, or whose vehicle type lost its price, gets no bill.
 */
export async function syncParkingPassBills(
  tx: Tx,
  passId: string,
  today: Date = dateOnlyToday(),
  options: SyncOptions = {},
): Promise<PassBillSync> {
  const pass = await findBillingPass(tx, passId);
  const terms = passBillTerms(pass.paidUntil);
  const isCurrent = (bill: { billingPeriod: Date | null }) =>
    bill.billingPeriod?.getTime() === terms.billingPeriod.getTime();

  const open = await tx.bill.findMany({
    where: { parkingPassId: pass.id, status: BillStatus.UNPAID },
    select: { id: true, billingPeriod: true, _count: { select: { payments: true, submissions: true } } },
  });
  const keepCurrent = pass.endedAt === null && !options.cancelCurrent;
  const unwanted = open.filter((bill) => !(keepCurrent && isCurrent(bill)));
  const cancelledBillIds = unwanted
    .filter((bill) => bill._count.payments === 0 && bill._count.submissions === 0)
    .map((bill) => bill.id);
  if (cancelledBillIds.length > 0) {
    await tx.bill.deleteMany({ where: { id: { in: cancelledBillIds }, status: BillStatus.UNPAID } });
  }

  const createdBillId =
    keepCurrent && pass.autoRenew && !open.some(isCurrent) ? await createNextPassBill(tx, pass, today) : null;

  return {
    createdBillId,
    cancelledBillIds,
    keptBillIds: unwanted.filter((bill) => !cancelledBillIds.includes(bill.id)).map((bill) => bill.id),
  };
}

/**
 * Raises the pass's next month at today's property price. Returns the bill for that month,
 * new or already there, or null when the pass cannot be billed.
 */
export async function createNextPassBill(tx: Tx, pass: BillingPass, today: Date): Promise<string | null> {
  const source = passBillSource(pass, today);
  if (!source) return null;
  const amount = await findPassPrice(tx, pass);
  if (!amount) return null;

  const terms = passBillTerms(pass.paidUntil);
  await tx.bill.createMany({
    data: [
      {
        organizationId: pass.organizationId,
        ...source,
        type: BillType.PARKING_PASS,
        amount,
        dueDate: terms.dueDate,
        billingPeriod: terms.billingPeriod,
        chargeName: passBillLabel(pass.plateDisplay),
        parkingPassId: pass.id,
      },
    ],
    skipDuplicates: true,
  });
  const bill = await tx.bill.findFirst({
    where: { parkingPassId: pass.id, billingPeriod: terms.billingPeriod },
    select: { id: true },
  });
  return bill?.id ?? null;
}

/**
 * Runs when a bill becomes paid. For a PARKING_PASS bill it records the month the money
 * bought as a pass payment linked to the bill, moves the paid-through date, and raises
 * the next month. The month starts the day after the paid-through date, or on the payment
 * day when the pass had lapsed by then. A bill that already has its pass payment is left
 * alone, so settling twice never adds a second month.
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
    select: { amount: true, parkingPassId: true, passPayment: { select: { id: true } } },
  });
  if (!bill.parkingPassId || bill.passPayment) return;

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

  const pass = await tx.parkingPass.findUniqueOrThrow({
    where: { id: bill.parkingPassId },
    select: {
      id: true,
      organizationId: true,
      paidUntil: true,
      property: { select: { parkingPassSettings: { select: { graceDays: true } } } },
    },
  });
  const period = renewedPassPeriod(
    { paidUntil: pass.paidUntil, anchorDay: await findPassAnchorDay(tx, pass.id, pass.paidUntil) },
    settling.paidOn,
    pass.property.parkingPassSettings?.graceDays ?? 0,
  );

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
  await tx.parkingPass.update({ where: { id: pass.id }, data: { paidUntil: period.periodEnd } });
  await syncParkingPassBills(tx, pass.id, today);
}

/**
 * Runs when a paid bill reopens because a payment was voided. The month that payment
 * bought is taken back: its pass payment is removed, the paid-through date returns to the
 * latest month still paid, and the reopened bill becomes the waiting bill again (the next
 * month's bill is cancelled unless payments keep it). The void is refused when the pass
 * was renewed after that month, since the later month was priced from it.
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
      passPayment: { select: { id: true, periodEnd: true, _count: { select: { refunds: true } } } },
    },
  });
  if (!bill.parkingPassId || !bill.passPayment) return;

  await lockParkingPass(tx, bill.parkingPassId);
  const pass = await tx.parkingPass.findUniqueOrThrow({
    where: { id: bill.parkingPassId },
    select: { id: true, plateDisplay: true, paidUntil: true },
  });
  if (bill.passPayment._count.refunds > 0) {
    throw new ConflictException(`Parking pass ${pass.plateDisplay} already refunded part of this month.`);
  }
  if (pass.paidUntil.getTime() !== bill.passPayment.periodEnd.getTime()) {
    throw new ConflictException(
      `Parking pass ${pass.plateDisplay} was renewed after this bill was paid, so this payment cannot be voided.`,
    );
  }

  await tx.parkingPassPayment.delete({ where: { id: bill.passPayment.id } });
  const latest = await tx.parkingPassPayment.aggregate({
    where: { passId: pass.id },
    _max: { periodEnd: true },
  });
  // A pass is always sold with a payment, so an earlier month is always left.
  await tx.parkingPass.update({
    where: { id: pass.id },
    data: { paidUntil: latest._max.periodEnd ?? pass.paidUntil },
  });
  await syncParkingPassBills(tx, pass.id, today);
}
