import { ParkingShiftStatus, PaymentDestinationType, PaymentMethod, PaymentSource, Prisma } from '@prisma/client';

import { PARKING_ATTENDANT_ROLE } from '../../src/core/auth/organization-roles';
import { allocateAcknowledgementNo } from '../../src/modules/bills/acknowledgement-number';
import { recomputeBillSettlement } from '../../src/modules/bills/bill-settlement';
import { addDaysUtc } from '../../src/modules/bills/billing-period.util';
import { syncParkingPassBills } from '../../src/modules/parking-passes/parking-pass-billing';
import { firstPassPeriod, plateDisplay, plateMatchKey } from '../../src/modules/parking-passes/parking-pass.util';
import { Tx, dateOnly } from './support';

/**
 * Monthly passes at the property with the parking terminals, so the pass reports,
 * the Parking Revenue pass lines, and the live shift's expected cash show something
 * on a fresh seed. Bills come from the real billing code, the way a sale or a bill
 * payment raises them in the app. Skipped once the organization has any pass.
 */

const GRACE_DAYS = 2;
const HOUR_MS = 60 * 60 * 1000;

const PRICES: Record<string, string> = { Car: '1500.00', Motorcycle: '800.00', Truck: '2500.00' };

interface PlannedPass {
  plate: string;
  vehicleType: keyof typeof PRICES;
  /** Index into the property's active leases, or null for a walk-in holder. */
  lease: number | null;
  holderName?: string;
  soldDaysAgo: number;
  sale: 'terminal' | 'office-cash' | 'office-wallet';
  /** Pay the pass's first bill this many days ago, through a staff bill payment. */
  firstBillPaidDaysAgo?: number;
  refund?: { amount: string; reason: string };
  ended?: { daysAgo: number; reason: string };
}

const PLAN: PlannedPass[] = [
  { plate: 'NCR 1001', vehicleType: 'Car', lease: 0, soldDaysAgo: 12, sale: 'office-cash' },
  { plate: 'NCR 2002', vehicleType: 'Car', lease: 1, soldDaysAgo: 40, sale: 'office-wallet', firstBillPaidDaysAgo: 12 },
  { plate: 'MC 3003', vehicleType: 'Motorcycle', lease: 2, soldDaysAgo: 38, sale: 'office-cash' },
  {
    plate: 'WLK 404',
    vehicleType: 'Car',
    lease: null,
    holderName: 'Ramon Dela Cruz',
    soldDaysAgo: 0,
    sale: 'terminal',
    refund: { amount: '300.00', reason: 'Charged the car rate; the holder parks a small car on the motorcycle row.' },
  },
  { plate: 'TRK 505', vehicleType: 'Truck', lease: null, holderName: 'Lito Hauling', soldDaysAgo: 50, sale: 'office-cash' },
  {
    plate: 'OLD 606',
    vehicleType: 'Car',
    lease: null,
    holderName: 'Nina Bautista',
    soldDaysAgo: 20,
    sale: 'office-cash',
    ended: { daysAgo: 5, reason: 'Holder sold the car.' },
  },
];

interface PassSeedContext {
  now: Date;
  organizationId: string;
  propertyId: string;
  today: Date;
  adminId: string;
  vehicleTypeIdByName: Map<string, string>;
  leases: { id: string; residentId: string; name: string; contact: string | null }[];
  openShift: { id: string; attendantId: string } | null;
  /** An enabled e-wallet destination the property offers, for the office online sale. */
  wallet: { id: string; displayName: string } | null;
}

export async function ensureParkingPasses(tx: Tx, organizationId: string, now: Date = new Date()): Promise<void> {
  const existing = await tx.parkingPass.findFirst({ where: { organizationId }, select: { id: true } });
  if (existing) {
    console.log('Parking passes already exist. Skipping the parking pass fixture.');
    return;
  }
  const context = await resolvePassContext(tx, organizationId, now);
  if (!context) return;

  await tx.parkingPassSettings.upsert({
    where: { propertyId: context.propertyId },
    create: { organizationId, propertyId: context.propertyId, graceDays: GRACE_DAYS },
    update: { graceDays: GRACE_DAYS },
  });
  await tx.parkingPassPrice.createMany({
    data: Object.entries(PRICES).map(([name, amount]) => ({
      organizationId,
      propertyId: context.propertyId,
      vehicleTypeId: requireVehicleType(context, name),
      amount: new Prisma.Decimal(amount),
    })),
    skipDuplicates: true,
  });

  let seeded = 0;
  for (const planned of PLAN) {
    if (planned.lease !== null && !context.leases[planned.lease]) continue;
    if (planned.sale === 'terminal' && !context.openShift) continue;
    await seedPass(tx, context, planned);
    seeded += 1;
  }
  console.log(`Parking passes: ${seeded} passes, prices, and ${GRACE_DAYS} grace days at the terminal property.`);
}

async function resolvePassContext(tx: Tx, organizationId: string, now: Date): Promise<PassSeedContext | null> {
  const terminal = await tx.parkingTerminal.findFirst({
    where: { organizationId },
    orderBy: { createdAt: 'asc' },
    select: { propertyId: true },
  });
  if (!terminal) {
    console.log('No parking terminal on this organization. Skipping the parking pass fixture.');
    return null;
  }
  const admin = await tx.member.findFirst({
    where: { organizationId, role: { in: ['owner', 'admin'] } },
    orderBy: { createdAt: 'asc' },
    select: { userId: true },
  });
  if (!admin) {
    console.log('No owner or admin to take office payments. Skipping the parking pass fixture.');
    return null;
  }

  const today = dateOnly(now);
  const [vehicleTypes, leases, openShift, attendants, wallet] = await Promise.all([
    tx.vehicleType.findMany({ where: { organizationId, isArchived: false }, select: { id: true, name: true } }),
    tx.lease.findMany({
      where: { organizationId, terminatedAt: null, endDate: { gte: today }, unit: { propertyId: terminal.propertyId } },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
      take: 3,
      select: { id: true, residentId: true, resident: { select: { firstName: true, lastName: true, contactNo: true } } },
    }),
    tx.parkingShift.findFirst({
      where: { status: ParkingShiftStatus.OPEN, terminal: { propertyId: terminal.propertyId } },
      orderBy: { openedAt: 'desc' },
      select: { id: true, attendantId: true },
    }),
    tx.member.count({ where: { organizationId, role: PARKING_ATTENDANT_ROLE } }),
    tx.paymentDestination.findFirst({
      where: {
        organizationId,
        isEnabled: true,
        type: PaymentDestinationType.E_WALLET,
        OR: [{ propertyId: terminal.propertyId }, { propertyId: null }],
      },
      orderBy: { displayOrder: 'asc' },
      select: { id: true, displayName: true },
    }),
  ]);
  const vehicleTypeIdByName = new Map(vehicleTypes.map((type) => [type.name, type.id]));
  if (Object.keys(PRICES).some((name) => !vehicleTypeIdByName.has(name))) {
    console.log('The Car, Motorcycle, and Truck vehicle types are missing. Skipping the parking pass fixture.');
    return null;
  }

  return {
    now,
    organizationId,
    propertyId: terminal.propertyId,
    today,
    adminId: admin.userId,
    vehicleTypeIdByName,
    leases: leases.map((lease) => ({
      id: lease.id,
      residentId: lease.residentId,
      name: `${lease.resident.firstName} ${lease.resident.lastName}`,
      contact: lease.resident.contactNo,
    })),
    openShift: attendants > 0 ? openShift : null,
    wallet,
  };
}

async function seedPass(tx: Tx, context: PassSeedContext, planned: PlannedPass): Promise<void> {
  const lease = planned.lease === null ? null : context.leases[planned.lease];
  const soldOn = addDaysUtc(context.today, -planned.soldDaysAgo);
  // A terminal sale happens on the live shift, which opened hours ago; office sales are mid-morning.
  const soldAt = planned.sale === 'terminal' ? new Date(context.now.getTime() - 2 * HOUR_MS) : new Date(soldOn.getTime() + 3 * HOUR_MS);
  const period = firstPassPeriod(soldOn);
  const onShift = planned.sale === 'terminal' ? context.openShift : null;
  const amount = new Prisma.Decimal(PRICES[planned.vehicleType]);
  // Without an enabled destination the office sale falls back to cash, as the app records it.
  const destination = planned.sale === 'office-wallet' ? context.wallet : null;

  const pass = await tx.parkingPass.create({
    data: {
      organizationId: context.organizationId,
      propertyId: context.propertyId,
      vehicleTypeId: requireVehicleType(context, planned.vehicleType),
      plateDisplay: plateDisplay(planned.plate),
      plateKey: plateMatchKey(planned.plate),
      holderName: lease?.name ?? planned.holderName ?? 'Walk-in holder',
      holderContact: lease?.contact ?? null,
      leaseId: lease?.id ?? null,
      autoRenew: lease !== null,
      paidUntil: period.periodEnd,
      createdAt: soldAt,
      payments: {
        create: {
          organizationId: context.organizationId,
          amount,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          anchorDay: period.anchorDay,
          method: destination ? PaymentMethod.ONLINE : PaymentMethod.CASH,
          destinationId: destination?.id ?? null,
          destinationName: destination?.displayName ?? null,
          takenById: onShift?.attendantId ?? context.adminId,
          shiftId: onShift?.id ?? null,
          paidAt: soldAt,
          createdAt: soldAt,
        },
      },
    },
    select: { id: true, payments: { select: { id: true } } },
  });
  await syncParkingPassBills(tx, pass.id, soldOn);

  if (planned.firstBillPaidDaysAgo !== undefined) {
    await payFirstBill(tx, context, pass.id, addDaysUtc(context.today, -planned.firstBillPaidDaysAgo));
  }
  if (planned.refund) {
    await tx.parkingPassRefund.create({
      data: {
        organizationId: context.organizationId,
        paymentId: pass.payments[0].id,
        amount: new Prisma.Decimal(planned.refund.amount),
        reason: planned.refund.reason,
        refundedById: context.adminId,
        createdAt: new Date(soldAt.getTime() + HOUR_MS),
      },
    });
  }
  if (planned.ended) {
    await tx.parkingPass.update({
      where: { id: pass.id },
      data: {
        endedAt: addDaysUtc(context.today, -planned.ended.daysAgo),
        endReason: planned.ended.reason,
        endedById: context.adminId,
      },
    });
    await syncParkingPassBills(tx, pass.id, context.today);
  }
  // Sync again on today's date, so a pass whose month rolled over since the sale is billed as the app would.
  if (!planned.ended) await syncParkingPassBills(tx, pass.id, context.today);
}

/**
 * A staff online payment on the pass's waiting bill, to the office e-wallet, settled through
 * the same path the app uses. Without a wallet destination it is taken as cash.
 */
async function payFirstBill(tx: Tx, context: PassSeedContext, passId: string, paidOn: Date): Promise<void> {
  const bill = await tx.bill.findFirst({
    where: { parkingPassId: passId, status: 'UNPAID' },
    orderBy: { dueDate: 'asc' },
    select: { id: true, amount: true },
  });
  if (!bill) return;
  const paidAt = new Date(paidOn.getTime() + 2 * HOUR_MS);
  await tx.payment.create({
    data: {
      organizationId: context.organizationId,
      billId: bill.id,
      amount: bill.amount,
      paidOn,
      method: context.wallet ? PaymentMethod.ONLINE : PaymentMethod.CASH,
      destinationId: context.wallet?.id ?? null,
      referenceNo: context.wallet ? 'MAYA-PASS-0001' : null,
      notes: context.wallet
        ? `Parking pass month sent to ${context.wallet.displayName} at the office`
        : 'Parking pass month paid in cash at the office',
      source: PaymentSource.STAFF,
      acknowledgementNo: await allocateAcknowledgementNo(tx, context.organizationId, paidAt),
      createdByUserId: context.adminId,
      createdAt: paidAt,
    },
  });
  await recomputeBillSettlement(tx, bill.id);
  await tx.parkingPassPayment.updateMany({ where: { billId: bill.id }, data: { paidAt, createdAt: paidAt } });
}

function requireVehicleType(context: PassSeedContext, name: string): string {
  const id = context.vehicleTypeIdByName.get(name);
  if (!id) throw new Error(`Vehicle type "${name}" is not in the seeded catalogue`);
  return id;
}
