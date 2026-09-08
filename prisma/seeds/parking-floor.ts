import {
  ParkingRoundingMode,
  ParkingSessionStatus,
  ParkingShiftStatus,
  Prisma,
} from '@prisma/client';

import { ParkingFeePlan, computeParkingFee } from '../../src/common/utils/parking-fee.util';
import { generateTicketCode } from '../../src/common/utils/parking-ticket-code.util';
import { PARKING_ATTENDANT_ROLE } from '../../src/core/auth/organization-roles';
import { Tx } from './support';

/**
 * A gate that has been trading, for the Parking Overview to have something to
 * show before a handheld exists.
 *
 * Phase 2A writes every row here from an H10S at a barrier. Until one is on the
 * floor, the admin surface has an empty table and no way to tell a working page
 * from a broken one, so this lays down a shift that is still open, two tills
 * waiting to be signed off, vehicles parked for varying lengths of time, and a
 * void with its reason. Every fee is priced through the same
 * `computeParkingFee` the API uses against the organization's own default rate
 * plan, so the figures reconcile with Settings instead of merely looking like
 * money.
 *
 * Idempotent by terminal: an organization that already has one is left alone,
 * which also means a real gate is never overwritten by fixtures.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const TERMINALS = ['Basement Gate', 'Podium Gate'] as const;

/** Plates are stored normalised (upper case, single-spaced) by the API. */
const IN_PARK = [
  { plate: 'NBC 4321', vehicleType: 'Car', hoursAgo: 6.5 },
  { plate: 'ABC 1234', vehicleType: 'Car', hoursAgo: 3.25 },
  { plate: 'TRK 8080', vehicleType: 'Truck', hoursAgo: 2 },
  { plate: 'MC 5512', vehicleType: 'Motorcycle', hoursAgo: 1.1 },
  { plate: 'XYZ 7788', vehicleType: 'Car', hoursAgo: 0.4 },
] as const;

const COLLECTED_ON_OPEN_SHIFT = [
  { plate: 'DEF 2211', vehicleType: 'Car', enteredHoursAgo: 5, stayHours: 2 },
  { plate: 'MC 9001', vehicleType: 'Motorcycle', enteredHoursAgo: 4, stayHours: 1.5 },
  { plate: 'GHI 3344', vehicleType: 'Car', enteredHoursAgo: 3.5, stayHours: 0.75 },
] as const;

const MORNING_TILL = [
  { plate: 'JKL 1010', vehicleType: 'Car', enteredHoursAgo: 30, stayHours: 3 },
  { plate: 'MNO 2020', vehicleType: 'Car', enteredHoursAgo: 29, stayHours: 1.25 },
  { plate: 'TRK 3030', vehicleType: 'Truck', enteredHoursAgo: 28, stayHours: 4 },
  { plate: 'MC 4040', vehicleType: 'Motorcycle', enteredHoursAgo: 26, stayHours: 0.5 },
] as const;

const EVENING_TILL = [
  { plate: 'PQR 5050', vehicleType: 'Car', enteredHoursAgo: 22, stayHours: 2.5 },
  { plate: 'STU 6060', vehicleType: 'Car', enteredHoursAgo: 20, stayHours: 1 },
] as const;

/** The guard counted twenty pesos short. A clean till teaches an admin nothing. */
const MORNING_SHORTFALL = 20;

const VOIDED = {
  plate: 'ZZZ 0099',
  vehicleType: 'Car',
  hoursAgo: 6.9,
  reason: 'Duplicate stub. The vehicle turned around at the barrier without entering.',
} as const;

const ratePlanInclude = {
  amounts: { select: { vehicleTypeId: true, amount: true } },
  durationTiers: {
    orderBy: { sortOrder: 'asc' as const },
    select: {
      incrementCount: true,
      amounts: { select: { vehicleTypeId: true, amount: true } },
    },
  },
  overtimeAmounts: { select: { vehicleTypeId: true, amount: true } },
} as const;

interface FloorContext {
  tx: Tx;
  organizationId: string;
  attendantId: string;
  adminId: string;
  vehicleTypeIdByName: Map<string, string>;
  ratePlanId: string;
  ratePlanName: string;
  plan: ParkingFeePlan;
  graceMinutes: number;
  roundingMode: ParkingRoundingMode;
}

export async function ensureParkingFloor(
  tx: Tx,
  organizationId: string,
  now: Date = new Date(),
): Promise<void> {
  const existing = await tx.parkingTerminal.findFirst({
    where: { organizationId },
    select: { id: true },
  });
  if (existing) {
    console.log('Parking terminals already exist. Skipping the parking floor fixture.');
    return;
  }

  const property = await tx.property.findFirst({
    where: { organizationId, isArchived: false },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true },
  });
  if (!property) {
    console.log('No property to bind a terminal to. Skipping the parking floor fixture.');
    return;
  }

  const attendant = await tx.member.findFirst({
    where: { organizationId, role: PARKING_ATTENDANT_ROLE },
    select: { userId: true },
  });
  if (!attendant) {
    console.log('No parking attendant on this organization. Skipping the parking floor fixture.');
    return;
  }

  const admin = await tx.member.findFirst({
    where: { organizationId, role: { in: ['owner', 'admin'] } },
    orderBy: { createdAt: 'asc' },
    select: { userId: true },
  });
  if (!admin) {
    console.log('No owner or admin to attribute a void to. Skipping the parking floor fixture.');
    return;
  }

  const rules = await tx.parkingRules.findUnique({ where: { organizationId } });
  const ratePlan = rules?.defaultTransientRatePlanId
    ? await tx.ratePlan.findFirst({
        where: { id: rules.defaultTransientRatePlanId },
        include: ratePlanInclude,
      })
    : null;
  if (!rules || !ratePlan) {
    console.log('No default parking rate plan is set. Skipping the parking floor fixture.');
    return;
  }

  const vehicleTypes = await tx.vehicleType.findMany({
    where: { organizationId, isArchived: false },
    select: { id: true, name: true },
  });

  const ctx: FloorContext = {
    tx,
    organizationId,
    attendantId: attendant.userId,
    adminId: admin.userId,
    vehicleTypeIdByName: new Map(vehicleTypes.map((type) => [type.name, type.id])),
    ratePlanId: ratePlan.id,
    ratePlanName: ratePlan.name,
    plan: {
      billingBasis: ratePlan.billingBasis,
      increment: ratePlan.increment,
      amounts: ratePlan.amounts.map(toFeeAmount),
      durationTiers: ratePlan.durationTiers.map((tier) => ({
        incrementCount: tier.incrementCount,
        amounts: tier.amounts.map(toFeeAmount),
      })),
      windowStartMinute: ratePlan.windowStartMinute,
      windowEndMinute: ratePlan.windowEndMinute,
      overtimeAmounts: ratePlan.overtimeAmounts.map(toFeeAmount),
    },
    graceMinutes: rules.graceMinutes,
    roundingMode: rules.roundingMode,
  };

  const terminals: Array<{ id: string; name: string }> = [];
  for (const name of TERMINALS) {
    terminals.push(
      await tx.parkingTerminal.create({
        data: { organizationId, propertyId: property.id, name },
        select: { id: true, name: true },
      }),
    );
  }
  const [basement, podium] = terminals;

  // The shift that is still trading. Its expected cash is not stored: the
  // Overview prices it live from the exits collected against it, which is
  // exactly the behaviour the fixture is there to exercise.
  const openShift = await tx.parkingShift.create({
    data: {
      organizationId,
      terminalId: basement.id,
      attendantId: ctx.attendantId,
      openedAt: hoursBefore(now, 7),
    },
    select: { id: true },
  });

  for (const vehicle of IN_PARK) {
    await openStay(ctx, {
      shiftId: openShift.id,
      terminalId: basement.id,
      plate: vehicle.plate,
      vehicleType: vehicle.vehicleType,
      entryAt: hoursBefore(now, vehicle.hoursAgo),
    });
  }

  for (const vehicle of COLLECTED_ON_OPEN_SHIFT) {
    await collectedStay(ctx, {
      entryShiftId: openShift.id,
      exitShiftId: openShift.id,
      terminalId: basement.id,
      plate: vehicle.plate,
      vehicleType: vehicle.vehicleType,
      entryAt: hoursBefore(now, vehicle.enteredHoursAgo),
      exitAt: hoursBefore(now, vehicle.enteredHoursAgo - vehicle.stayHours),
    });
  }

  await voidedStay(ctx, {
    shiftId: openShift.id,
    terminalId: basement.id,
    entryAt: hoursBefore(now, VOIDED.hoursAgo),
    voidedAt: hoursBefore(now, VOIDED.hoursAgo - 0.2),
  });

  // Two tills waiting on a confirm: one short, one exact. Both were declared
  // yesterday, so the confirm queue is not empty on a first look at the page.
  await declaredShift(ctx, {
    terminalId: basement.id,
    openedAt: hoursBefore(now, 32),
    declaredAt: hoursBefore(now, 21),
    vehicles: MORNING_TILL,
    now,
    shortfall: MORNING_SHORTFALL,
    note: 'Counted twice. Twenty short against the tape.',
  });

  await declaredShift(ctx, {
    terminalId: podium.id,
    openedAt: hoursBefore(now, 24),
    declaredAt: hoursBefore(now, 14),
    vehicles: EVENING_TILL,
    now,
    shortfall: 0,
    note: null,
  });

  console.log(
    `Parking floor seeded at "${property.name}": ${TERMINALS.length} terminals, ` +
      `${IN_PARK.length} vehicles in park, 2 tills awaiting confirmation.`,
  );
}

async function openStay(
  ctx: FloorContext,
  args: {
    shiftId: string;
    terminalId: string;
    plate: string;
    vehicleType: string;
    entryAt: Date;
  },
): Promise<void> {
  await ctx.tx.parkingSession.create({
    data: {
      organizationId: ctx.organizationId,
      ticketCode: generateTicketCode(),
      plateNumber: args.plate,
      terminalId: args.terminalId,
      vehicleTypeId: requireVehicleType(ctx, args.vehicleType),
      entryShiftId: args.shiftId,
      entryAttendantId: ctx.attendantId,
      entryAt: args.entryAt,
      createdAt: args.entryAt,
    },
  });
}

/**
 * A paid exit, priced the way the API prices one and snapshotted the same way:
 * plan id and name, billed minutes and amount are frozen onto the row, so a
 * rate an admin edits later does not silently restate yesterday's takings.
 */
async function collectedStay(
  ctx: FloorContext,
  args: {
    entryShiftId: string;
    exitShiftId: string;
    terminalId: string;
    plate: string;
    vehicleType: string;
    entryAt: Date;
    exitAt: Date;
  },
): Promise<Prisma.Decimal> {
  const vehicleTypeId = requireVehicleType(ctx, args.vehicleType);
  const fee = computeParkingFee({
    entryAt: args.entryAt,
    exitAt: args.exitAt,
    vehicleTypeId,
    plan: ctx.plan,
    rules: { graceMinutes: ctx.graceMinutes, roundingMode: ctx.roundingMode },
  });
  if (fee === null) {
    throw new Error(`Default rate plan has no price for ${args.vehicleType}`);
  }

  const feeAmount = new Prisma.Decimal(fee.toFixed(2));
  const tendered = tenderedFor(feeAmount);
  const stayMinutes = Math.max(
    0,
    Math.floor((args.exitAt.getTime() - args.entryAt.getTime()) / MINUTE_MS),
  );

  await ctx.tx.parkingSession.create({
    data: {
      organizationId: ctx.organizationId,
      ticketCode: generateTicketCode(),
      plateNumber: args.plate,
      status: ParkingSessionStatus.PAID,
      terminalId: args.terminalId,
      vehicleTypeId,
      entryShiftId: args.entryShiftId,
      entryAttendantId: ctx.attendantId,
      exitShiftId: args.exitShiftId,
      exitAttendantId: ctx.attendantId,
      entryAt: args.entryAt,
      exitAt: args.exitAt,
      ratePlanId: ctx.ratePlanId,
      ratePlanName: ctx.ratePlanName,
      billedMinutes: Math.max(0, stayMinutes - ctx.graceMinutes),
      feeAmount,
      amountTendered: tendered,
      changeGiven: tendered.minus(feeAmount),
      createdAt: args.entryAt,
    },
  });
  return feeAmount;
}

async function voidedStay(
  ctx: FloorContext,
  args: { shiftId: string; terminalId: string; entryAt: Date; voidedAt: Date },
): Promise<void> {
  await ctx.tx.parkingSession.create({
    data: {
      organizationId: ctx.organizationId,
      ticketCode: generateTicketCode(),
      plateNumber: VOIDED.plate,
      status: ParkingSessionStatus.VOID,
      terminalId: args.terminalId,
      vehicleTypeId: requireVehicleType(ctx, VOIDED.vehicleType),
      entryShiftId: args.shiftId,
      entryAttendantId: ctx.attendantId,
      entryAt: args.entryAt,
      voidedAt: args.voidedAt,
      voidedReason: VOIDED.reason,
      voidedById: ctx.adminId,
      createdAt: args.entryAt,
    },
  });
}

/**
 * A finished turn at one gate: its exits, then the declaration.
 *
 * `expectedCash` is the sum of what was actually collected on the shift, which
 * is how `declareShift` computes it. The declared count is that figure less the
 * shortfall, so the variance the Overview shows is arithmetic an admin can
 * check against the rows rather than a number invented for the fixture.
 */
async function declaredShift(
  ctx: FloorContext,
  args: {
    terminalId: string;
    openedAt: Date;
    declaredAt: Date;
    vehicles: readonly { plate: string; vehicleType: string; enteredHoursAgo: number; stayHours: number }[];
    now: Date;
    shortfall: number;
    note: string | null;
  },
): Promise<void> {
  const shift = await ctx.tx.parkingShift.create({
    data: {
      organizationId: ctx.organizationId,
      terminalId: args.terminalId,
      attendantId: ctx.attendantId,
      openedAt: args.openedAt,
      // This is historical data. Insert it in its final state so it never
      // competes with the live shift for the one-OPEN-shift partial index.
      status: ParkingShiftStatus.DECLARED,
      declaredAt: args.declaredAt,
    },
    select: { id: true },
  });

  let expected = new Prisma.Decimal(0);
  for (const vehicle of args.vehicles) {
    const fee = await collectedStay(ctx, {
      entryShiftId: shift.id,
      exitShiftId: shift.id,
      terminalId: args.terminalId,
      plate: vehicle.plate,
      vehicleType: vehicle.vehicleType,
      entryAt: hoursBefore(args.now, vehicle.enteredHoursAgo),
      exitAt: hoursBefore(args.now, vehicle.enteredHoursAgo - vehicle.stayHours),
    });
    expected = expected.plus(fee);
  }

  await ctx.tx.parkingShift.update({
    where: { id: shift.id },
    data: {
      expectedCash: expected,
      declaredCash: expected.minus(args.shortfall),
      note: args.note,
    },
  });
}

function requireVehicleType(ctx: FloorContext, name: string): string {
  const id = ctx.vehicleTypeIdByName.get(name);
  if (!id) throw new Error(`Vehicle type "${name}" is not in the seeded catalogue`);
  return id;
}

/**
 * Guards are handed notes, not exact change: the fee rounded up to the next 50.
 * A stay that fell inside grace costs nothing and nothing changes hands.
 */
function tenderedFor(fee: Prisma.Decimal): Prisma.Decimal {
  const amount = Number(fee);
  if (amount <= 0) return new Prisma.Decimal(0);
  return new Prisma.Decimal((Math.ceil(amount / 50) * 50).toFixed(2));
}

function hoursBefore(now: Date, hours: number): Date {
  return new Date(now.getTime() - hours * HOUR_MS);
}

function toFeeAmount(row: { vehicleTypeId: string; amount: Prisma.Decimal }) {
  return { vehicleTypeId: row.vehicleTypeId, amount: row.amount.toFixed(2) };
}
