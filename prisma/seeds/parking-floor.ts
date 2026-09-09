import {
  ParkingRoundingMode,
  ParkingSessionStatus,
  ParkingShiftStatus,
  Prisma,
} from '@prisma/client';

import { manilaDateOnly } from '../../src/common/utils/date.util';
import { ParkingFeePlan, computeParkingFee } from '../../src/common/utils/parking-fee.util';
import { generateTicketCode } from '../../src/common/utils/parking-ticket-code.util';
import { PARKING_ATTENDANT_ROLE } from '../../src/core/auth/organization-roles';
import {
  FloorPlan,
  HISTORY_DAYS,
  PlannedShift,
  PlannedStay,
  VehicleTypeName,
  planParkingFloor,
} from './parking-floor.plan';
import { Tx } from './support';

/**
 * Two months of a parking gate that has been trading, so every parking surface
 * has something real to show before a handheld is on the floor.
 *
 * Phase 2A writes every row here from an H10S at a barrier. Until one exists,
 * the Overview and the three gate reports have empty tables and no way to tell
 * a working page from a broken one. This lays down about sixty days of it: days
 * that traded and days the gate stayed shut, two gates, three attendants
 * rotating through morning and evening tills, tills that balanced and tills
 * that did not, voids with their reasons and the admin who decided them, and a
 * live shift with vehicles still in the park.
 *
 * `parking-floor.plan.ts` decides the shape. This half turns it into rows and
 * prices every exit through the same `computeParkingFee` the API uses, so the
 * figures reconcile with the rate board in Settings rather than merely looking
 * like money.
 *
 * Idempotent by terminal: an organization that already has one is left alone,
 * which also means a real gate is never overwritten by fixtures.
 */

const MINUTE_MS = 60_000;

const TERMINALS: { key: 'basement' | 'podium'; name: string }[] = [
  { key: 'basement', name: 'Basement Gate' },
  { key: 'podium', name: 'Podium Gate' },
];

const VEHICLE_TYPE_NAMES: VehicleTypeName[] = ['Car', 'Motorcycle', 'Truck'];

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

interface BoardPlan {
  id: string;
  name: string;
  plan: ParkingFeePlan;
}

interface FloorContext {
  organizationId: string;
  attendantIds: string[];
  adminIds: string[];
  vehicleTypeIdByName: Map<string, string>;
  board: BoardPlan[];
  graceMinutes: number;
  roundingMode: ParkingRoundingMode;
}

/** A stay with its money worked out, ready to be written. */
interface PricedStay {
  stay: PlannedStay;
  vehicleTypeId: string;
  ratePlanId: string | null;
  ratePlanName: string | null;
  billedMinutes: number | null;
  feeAmount: Prisma.Decimal | null;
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

  const context = await resolveContext(tx, organizationId);
  if (!context) return;

  const property = await tx.property.findFirst({
    where: { organizationId, isArchived: false },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true },
  });
  if (!property) {
    console.log('No property to bind a terminal to. Skipping the parking floor fixture.');
    return;
  }

  // Sequential rather than a Promise.all: these share one transaction, and a
  // pooled client running two statements at once is what the pg deprecation in
  // main.ts is about.
  const terminalIdByKey = new Map<string, string>();
  for (const terminal of TERMINALS) {
    const row = await tx.parkingTerminal.create({
      data: { organizationId, propertyId: property.id, name: terminal.name },
      select: { id: true },
    });
    terminalIdByKey.set(terminal.key, row.id);
  }

  const floor = planParkingFloor(now, {
    attendantCount: context.attendantIds.length,
    adminCount: context.adminIds.length,
  });

  const priced = floor.stays.map((stay) => priceStay(context, stay));
  const collectedByShift = sumCollected(floor, priced);

  const shiftIdByKey = await writeShifts(tx, context, floor, terminalIdByKey, collectedByShift);
  await writeStays(tx, context, priced, terminalIdByKey, shiftIdByKey, floor);

  report(property.name, floor, priced);
}

/**
 * Everything the fixture needs to exist before it writes anything, resolved in
 * one place so a missing piece is reported as a skip rather than a crash two
 * hundred rows into a production seed.
 */
async function resolveContext(tx: Tx, organizationId: string): Promise<FloorContext | null> {
  const attendants = await tx.member.findMany({
    where: { organizationId, role: PARKING_ATTENDANT_ROLE },
    orderBy: { createdAt: 'asc' },
    select: { userId: true },
  });
  if (attendants.length === 0) {
    console.log('No parking attendant on this organization. Skipping the parking floor fixture.');
    return null;
  }

  const admins = await tx.member.findMany({
    where: { organizationId, role: { in: ['owner', 'admin'] } },
    orderBy: { createdAt: 'asc' },
    select: { userId: true },
  });
  if (admins.length === 0) {
    console.log('No owner or admin to attribute a void to. Skipping the parking floor fixture.');
    return null;
  }

  const rules = await tx.parkingRules.findUnique({ where: { organizationId } });
  if (!rules) {
    console.log('No parking rules on this organization. Skipping the parking floor fixture.');
    return null;
  }

  const ratePlans = await tx.ratePlan.findMany({
    where: { organizationId, isArchived: false },
    include: ratePlanInclude,
    orderBy: { createdAt: 'asc' },
  });
  if (ratePlans.length === 0) {
    console.log('No parking rate plans on this organization. Skipping the parking floor fixture.');
    return null;
  }

  const vehicleTypes = await tx.vehicleType.findMany({
    where: { organizationId, isArchived: false },
    select: { id: true, name: true },
  });
  const vehicleTypeIdByName = new Map(vehicleTypes.map((type) => [type.name, type.id]));
  const missing = VEHICLE_TYPE_NAMES.filter((name) => !vehicleTypeIdByName.has(name));
  if (missing.length > 0) {
    console.log(
      `Vehicle types ${missing.join(', ')} are not on this organization's catalogue. ` +
        'Skipping the parking floor fixture.',
    );
    return null;
  }

  return {
    organizationId,
    attendantIds: attendants.map((member) => member.userId),
    adminIds: admins.map((member) => member.userId),
    vehicleTypeIdByName,
    board: ratePlans.map(toBoardPlan),
    graceMinutes: rules.graceMinutes,
    roundingMode: rules.roundingMode,
  };
}

/**
 * What the driver paid, at the best rate the board offers for the stay.
 *
 * Every plan on the board is quoted and the cheapest wins, which is what a
 * posted rate board is for: an hour is charged hourly, a night is cheaper on
 * the daily rate than on twelve hourly ones, and a car left for a month settles
 * on the monthly rate rather than on thirty daily ones. Each quote comes from
 * `computeParkingFee`, so the plan named on a row prices the row exactly as
 * Settings says it should.
 *
 * The shipped handheld quotes only the default transient plan. This fixture is
 * deliberately wider so that the daily, weekly and monthly rows of the board,
 * and the per-plan figures on the reports, are exercised by something rather
 * than sitting untested until the first long-stay driver turns up.
 */
function priceStay(context: FloorContext, stay: PlannedStay): PricedStay {
  const vehicleTypeId = context.vehicleTypeIdByName.get(stay.vehicleTypeName);
  if (!vehicleTypeId) {
    throw new Error(`Vehicle type "${stay.vehicleTypeName}" is not in the seeded catalogue`);
  }

  if (!stay.exitAt) {
    return {
      stay,
      vehicleTypeId,
      ratePlanId: null,
      ratePlanName: null,
      billedMinutes: null,
      feeAmount: null,
    };
  }

  let best: { plan: BoardPlan; fee: number } | null = null;
  for (const plan of context.board) {
    const fee = computeParkingFee({
      entryAt: stay.entryAt,
      exitAt: stay.exitAt,
      vehicleTypeId,
      plan: plan.plan,
      rules: { graceMinutes: context.graceMinutes, roundingMode: context.roundingMode },
    });
    if (fee === null) continue;
    if (!best || fee < best.fee) best = { plan, fee };
  }
  if (!best) {
    throw new Error(`No rate plan on the board prices a ${stay.vehicleTypeName}`);
  }

  const stayMinutes = Math.max(
    0,
    Math.floor((stay.exitAt.getTime() - stay.entryAt.getTime()) / MINUTE_MS),
  );

  return {
    stay,
    vehicleTypeId,
    ratePlanId: best.plan.id,
    ratePlanName: best.plan.name,
    billedMinutes: Math.max(0, stayMinutes - context.graceMinutes),
    feeAmount: new Prisma.Decimal(best.fee.toFixed(2)),
  };
}

/** What each till actually took, which is how `declareShift` builds expected. */
function sumCollected(floor: FloorPlan, priced: PricedStay[]): Map<string, Prisma.Decimal> {
  const byShift = new Map<string, Prisma.Decimal>();
  for (const shift of floor.shifts) {
    byShift.set(shift.key, new Prisma.Decimal(0));
  }
  for (const row of priced) {
    const key = row.stay.exitShiftKey;
    if (!key || !row.feeAmount) continue;
    byShift.set(key, (byShift.get(key) ?? new Prisma.Decimal(0)).plus(row.feeAmount));
  }
  return byShift;
}

/**
 * Tills, written in the state they ended in.
 *
 * Historical shifts are inserted already declared or confirmed rather than
 * opened and then closed, so they never compete with the live shift for the
 * one-OPEN-shift-per-terminal partial index. The declared count is what the
 * till collected plus the amount the guard was out by, so the variance a
 * reader sees is arithmetic they can check against the rows underneath it.
 *
 * The live till carries no `expectedCash`: the Overview prices it from the
 * exits collected against it, which is exactly the behaviour worth exercising.
 */
async function writeShifts(
  tx: Tx,
  context: FloorContext,
  floor: FloorPlan,
  terminalIdByKey: Map<string, string>,
  collectedByShift: Map<string, Prisma.Decimal>,
): Promise<Map<string, string>> {
  const shiftIdByKey = new Map<string, string>();

  for (const shift of floor.shifts) {
    const row = await tx.parkingShift.create({
      data: {
        organizationId: context.organizationId,
        terminalId: requireTerminal(terminalIdByKey, shift.terminal),
        attendantId: context.attendantIds[shift.attendantIndex],
        openedAt: shift.openedAt,
        createdAt: shift.openedAt,
        status: shift.status,
        declaredAt: shift.declaredAt,
        confirmedAt: shift.confirmedAt,
        confirmedById:
          shift.confirmedByIndex === null ? null : context.adminIds[shift.confirmedByIndex],
        note: shift.note,
        ...declaredCounts(shift, collectedByShift.get(shift.key)),
      },
      select: { id: true },
    });
    shiftIdByKey.set(shift.key, row.id);
  }

  return shiftIdByKey;
}

function declaredCounts(
  shift: PlannedShift,
  collected: Prisma.Decimal | undefined,
): { expectedCash: Prisma.Decimal | null; declaredCash: Prisma.Decimal | null } {
  if (shift.status === ParkingShiftStatus.OPEN) {
    return { expectedCash: null, declaredCash: null };
  }
  const expected = collected ?? new Prisma.Decimal(0);
  return { expectedCash: expected, declaredCash: expected.plus(shift.varianceAmount) };
}

/**
 * The stays themselves, in one insert.
 *
 * Batched rather than created one at a time because two months of a working
 * gate is several hundred rows, and several hundred round trips inside one
 * transaction is how a seed ends up fighting its own statement timeout.
 */
async function writeStays(
  tx: Tx,
  context: FloorContext,
  priced: PricedStay[],
  terminalIdByKey: Map<string, string>,
  shiftIdByKey: Map<string, string>,
  floor: FloorPlan,
): Promise<void> {
  const terminalByShiftKey = new Map(floor.shifts.map((shift) => [shift.key, shift.terminal]));

  const rows = priced.map((row) => {
    const { stay } = row;
    const terminal = terminalByShiftKey.get(stay.entryShiftKey);
    if (!terminal) throw new Error(`Stay points at unknown shift ${stay.entryShiftKey}`);

    const tendered = row.feeAmount ? tenderedFor(row.feeAmount) : null;

    return {
      organizationId: context.organizationId,
      ticketCode: generateTicketCode(),
      plateNumber: stay.plateNumber,
      status: statusOf(stay),
      terminalId: requireTerminal(terminalIdByKey, terminal),
      vehicleTypeId: row.vehicleTypeId,
      entryShiftId: requireShift(shiftIdByKey, stay.entryShiftKey),
      entryAttendantId: context.attendantIds[stay.entryAttendantIndex],
      exitShiftId: stay.exitShiftKey ? requireShift(shiftIdByKey, stay.exitShiftKey) : null,
      exitAttendantId:
        stay.exitAttendantIndex === null ? null : context.attendantIds[stay.exitAttendantIndex],
      entryAt: stay.entryAt,
      exitAt: stay.exitAt,
      ratePlanId: row.ratePlanId,
      ratePlanName: row.ratePlanName,
      billedMinutes: row.billedMinutes,
      feeAmount: row.feeAmount,
      amountTendered: tendered,
      changeGiven: tendered && row.feeAmount ? tendered.minus(row.feeAmount) : null,
      voidedAt: stay.voidedAt,
      voidedReason: stay.voidedReason,
      voidedById: stay.voidedByIndex === null ? null : context.adminIds[stay.voidedByIndex],
      createdAt: stay.entryAt,
    };
  });

  await tx.parkingSession.createMany({ data: rows });
}

function statusOf(stay: PlannedStay): ParkingSessionStatus {
  if (stay.voidedAt) return ParkingSessionStatus.VOID;
  if (stay.exitAt) return ParkingSessionStatus.PAID;
  return ParkingSessionStatus.OPEN;
}

function report(propertyName: string, floor: FloorPlan, priced: PricedStay[]): void {
  const paid = priced.filter((row) => row.feeAmount !== null);
  const collected = paid.reduce(
    (sum, row) => sum.plus(row.feeAmount ?? 0),
    new Prisma.Decimal(0),
  );
  const voided = floor.stays.filter((stay) => stay.voidedAt).length;
  const inPark = floor.stays.filter((stay) => !stay.exitAt && !stay.voidedAt).length;
  const awaiting = floor.shifts.filter(
    (shift) => shift.status === ParkingShiftStatus.DECLARED,
  ).length;
  const off = floor.shifts.filter(
    (shift) => shift.status !== ParkingShiftStatus.OPEN && shift.varianceAmount !== 0,
  ).length;

  const tradingDays = new Set(floor.shifts.map((shift) => manilaDateOnly(shift.openedAt))).size;
  console.log(
    `Parking floor seeded at "${propertyName}": ${tradingDays} trading days out of the last ` +
      `${HISTORY_DAYS}, across ${TERMINALS.length} gates.`,
  );
  console.log(
    `  ${paid.length} collected exits totalling PHP ${collected.toFixed(2)}, ` +
      `${voided} voids, ${inPark} vehicles still in park.`,
  );
  console.log(
    `  ${floor.shifts.length} tills: ${awaiting} awaiting confirmation, ${off} that did not balance.`,
  );
}

function requireTerminal(terminalIdByKey: Map<string, string>, key: string): string {
  const id = terminalIdByKey.get(key);
  if (!id) throw new Error(`Terminal "${key}" was not created`);
  return id;
}

function requireShift(shiftIdByKey: Map<string, string>, key: string): string {
  const id = shiftIdByKey.get(key);
  if (!id) throw new Error(`Shift "${key}" was not created`);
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

function toBoardPlan(row: {
  id: string;
  name: string;
  billingBasis: ParkingFeePlan['billingBasis'];
  increment: number;
  windowStartMinute: number | null;
  windowEndMinute: number | null;
  amounts: { vehicleTypeId: string; amount: Prisma.Decimal }[];
  durationTiers: {
    incrementCount: number;
    amounts: { vehicleTypeId: string; amount: Prisma.Decimal }[];
  }[];
  overtimeAmounts: { vehicleTypeId: string; amount: Prisma.Decimal }[];
}): BoardPlan {
  return {
    id: row.id,
    name: row.name,
    plan: {
      billingBasis: row.billingBasis,
      increment: row.increment,
      amounts: row.amounts.map(toFeeAmount),
      durationTiers: row.durationTiers.map((tier) => ({
        incrementCount: tier.incrementCount,
        amounts: tier.amounts.map(toFeeAmount),
      })),
      windowStartMinute: row.windowStartMinute,
      windowEndMinute: row.windowEndMinute,
      overtimeAmounts: row.overtimeAmounts.map(toFeeAmount),
    },
  };
}

function toFeeAmount(row: { vehicleTypeId: string; amount: Prisma.Decimal }) {
  return { vehicleTypeId: row.vehicleTypeId, amount: row.amount.toFixed(2) };
}
