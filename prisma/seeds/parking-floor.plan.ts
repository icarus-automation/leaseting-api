import { ParkingShiftStatus } from '@prisma/client';

import { MANILA_OFFSET_MS } from '../../src/common/utils/date.util';


const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;

export const HISTORY_DAYS = 60;
export const MAX_IN_PARK_VEHICLES = 3;

const AWAITING_CONFIRM_DAYS = 2;
const LIVE_SHIFT_MIN_AGE_MINUTES = 3 * 60;
const LIVE_SHIFT_MAX_AGE_MINUTES = 7 * 60;

const CLOSURE = { fromDayOffset: 28, days: 3 };

export type TerminalKey = 'basement' | 'podium';
export type VehicleTypeName = 'Car' | 'Motorcycle' | 'Truck';

export interface PlannedShift {
  key: string;
  terminal: TerminalKey;
  attendantIndex: number;
  openedAt: Date;
  closedAt: Date | null;
  status: ParkingShiftStatus;
  declaredAt: Date | null;
  confirmedAt: Date | null;
  confirmedByIndex: number | null;
  entries: number;
  varianceAmount: number;
  note: string | null;
}

export interface PlannedStay {
  plateNumber: string;
  vehicleTypeName: VehicleTypeName;
  entryAt: Date;
  entryShiftKey: string;
  entryAttendantIndex: number;
  exitAt: Date | null;
  exitShiftKey: string | null;
  exitAttendantIndex: number | null;
  voidedAt: Date | null;
  voidedReason: string | null;
  voidedByIndex: number | null;
}

export interface FloorPlan {
  shifts: PlannedShift[];
  stays: PlannedStay[];
}

const FLEET: { plate: string; type: VehicleTypeName }[] = [
  ...['ABC 1234', 'NBC 4321', 'DEF 2211', 'GHI 3344', 'JKL 1010', 'MNO 2020'].map(toCar),
  ...['PQR 5050', 'STU 6060', 'VWX 7070', 'YZA 8080', 'BCD 9090', 'EFG 1122'].map(toCar),
  ...['HIJ 3355', 'KLM 4466', 'NOP 5577', 'QRS 6688', 'TUV 7799', 'WXY 8811'].map(toCar),
  ...['ZAB 9922', 'CDE 1133', 'FGH 2244', 'IJK 3366', 'LMN 4477', 'OPQ 5588'].map(toCar),
  ...['RST 6699', 'UVW 7711', 'XYZ 7788', 'AAB 2233', 'CCD 4455', 'EEF 6677'].map(toCar),
  ...['MC 5512', 'MC 9001', 'MC 4040', 'MC 7823', 'MC 3391', 'MC 6604'].map(toMotorcycle),
  ...['MC 1178', 'MC 8845', 'MC 2260', 'MC 5019'].map(toMotorcycle),
  ...['TRK 8080', 'TRK 3030', 'TRK 5150', 'TRK 6262', 'TRK 7373'].map(toTruck),
];

function toCar(plate: string): { plate: string; type: VehicleTypeName } {
  return { plate, type: 'Car' };
}
function toMotorcycle(plate: string): { plate: string; type: VehicleTypeName } {
  return { plate, type: 'Motorcycle' };
}
function toTruck(plate: string): { plate: string; type: VehicleTypeName } {
  return { plate, type: 'Truck' };
}

const VOID_REASONS = [
  'Duplicate stub. The vehicle turned around at the barrier without entering.',
  'Stub printed twice for the same vehicle. This is the spare.',
  'Wrong plate keyed at entry. Re-issued under the correct one.',
  'Test stub printed while the attendant was checking the printer.',
  'Vehicle waved through by building security. Never took a bay.',
  'Wrong vehicle type selected at entry. Re-issued as a motorcycle.',
];

const SHORT_NOTES = [
  'Counted twice. Short against the tape.',
  'Two hundred handed to the relief guard and not logged.',
  'Change drawer started light this morning.',
  'Short. Guard says a driver walked off before taking change.',
];

const OVER_NOTES = [
  'Over. A driver waved off his change.',
  'Extra in the drawer. Float from the previous shift was not zeroed.',
  'Over against the tape. Recounted twice, same figure.',
];

interface DayShape {
  entries: number;
  podiumOpen: boolean;
}

function shapeOfDay(rng: () => number, weekday: number, dayOffset: number): DayShape {
  const sunday = weekday === 0;
  const saturday = weekday === 6;

  const shut =
    dayOffset <= CLOSURE.fromDayOffset && dayOffset > CLOSURE.fromDayOffset - CLOSURE.days;
  if (shut) return { entries: 0, podiumOpen: false };

  if (sunday && rng() < 0.55) return { entries: 0, podiumOpen: false };
  if (!sunday && !saturday && rng() < 0.06) return { entries: 0, podiumOpen: false };

  const entries = sunday
    ? between(rng, 3, 7)
    : saturday
      ? between(rng, 5, 12)
      : between(rng, 8, 20);

  return { entries, podiumOpen: entries >= 11 && rng() < 0.8 };
}

export interface PlanOptions {
  attendantCount: number;
  adminCount: number;
  historyDays?: number;
  seed?: number;
}

export function planParkingFloor(now: Date, options: PlanOptions): FloorPlan {
  const days = options.historyDays ?? HISTORY_DAYS;
  const rng = mulberry32(options.seed ?? 0x9e3779b9);

  const shifts = planShifts(rng, now, days, options);
  const byTerminal = groupByTerminal(shifts);
  const stays = planStays(rng, now, shifts, byTerminal, options);

  return { shifts, stays };
}


function planShifts(
  rng: () => number,
  now: Date,
  days: number,
  options: PlanOptions,
): PlannedShift[] {
  const shifts: PlannedShift[] = [];
  let attendantTurn = 0;
  let adminTurn = 0;

  for (let dayOffset = days - 1; dayOffset >= 1; dayOffset -= 1) {
    const weekday = weekdayOf(now, dayOffset);
    const shape = shapeOfDay(rng, weekday, dayOffset);
    if (shape.entries === 0) continue;

    const tills: {
      terminal: TerminalKey;
      label: string;
      openHour: number;
      closeHour: number;
      share: number;
    }[] = [
      { terminal: 'basement', label: 'morning', openHour: 6, closeHour: 14, share: 0.45 },
      { terminal: 'basement', label: 'evening', openHour: 14, closeHour: 22, share: 0.35 },
    ];
    if (shape.podiumOpen) {
      tills.push({ terminal: 'podium', label: 'day', openHour: 8, closeHour: 20, share: 0.2 });
    }
    const totalShare = tills.reduce((sum, till) => sum + till.share, 0);

    for (const till of tills) {
      const openedAt = manilaInstant(now, dayOffset, till.openHour, between(rng, 0, 12));
      const closedAt = manilaInstant(now, dayOffset, till.closeHour, between(rng, 2, 25));
      if (closedAt > now) continue;

      shifts.push({
        key: `d${dayOffset}-${till.terminal}-${till.label}`,
        terminal: till.terminal,
        attendantIndex: attendantTurn++ % options.attendantCount,
        openedAt,
        closedAt,
        entries: Math.max(1, Math.round((shape.entries * till.share) / totalShare)),
        ...closingState(rng, dayOffset, closedAt, options, () => adminTurn++),
      });
    }
  }

  shifts.push(liveShift(rng, now, options, attendantTurn));
  return shifts;
}

function liveShift(
  rng: () => number,
  now: Date,
  options: PlanOptions,
  attendantTurn: number,
): PlannedShift {
  return {
    key: 'live-basement',
    terminal: 'basement',
    attendantIndex: attendantTurn % options.attendantCount,
    openedAt: liveShiftOpenedAt(rng, now),
    closedAt: null,
    entries: between(rng, 5, 7),
    status: ParkingShiftStatus.OPEN,
    declaredAt: null,
    confirmedAt: null,
    confirmedByIndex: null,
    varianceAmount: 0,
    note: null,
  };
}

function liveShiftOpenedAt(rng: () => number, now: Date): Date {
  const todayStartedAt = manilaInstant(now, 0, 0, 0);
  const elapsedMinutes = Math.max(
    0,
    Math.floor((now.getTime() - todayStartedAt.getTime()) / MINUTE_MS),
  );
  const oldestMinutes = Math.min(LIVE_SHIFT_MAX_AGE_MINUTES, elapsedMinutes);
  const newestMinutes = Math.min(LIVE_SHIFT_MIN_AGE_MINUTES, oldestMinutes);
  const minutesAgo = oldestMinutes === 0 ? 0 : between(rng, newestMinutes, oldestMinutes);
  return new Date(now.getTime() - minutesAgo * MINUTE_MS);
}

function closingState(
  rng: () => number,
  dayOffset: number,
  closedAt: Date | null,
  options: PlanOptions,
  nextAdmin: () => number,
): Pick<
  PlannedShift,
  'status' | 'declaredAt' | 'confirmedAt' | 'confirmedByIndex' | 'varianceAmount' | 'note'
> {
  if (!closedAt) {
    return {
      status: ParkingShiftStatus.OPEN,
      declaredAt: null,
      confirmedAt: null,
      confirmedByIndex: null,
      varianceAmount: 0,
      note: null,
    };
  }

  const declaredAt = new Date(closedAt.getTime() + between(rng, 3, 18) * MINUTE_MS);
  const { varianceAmount, note } = countOf(rng);
  const awaiting = dayOffset <= AWAITING_CONFIRM_DAYS;

  return {
    status: awaiting ? ParkingShiftStatus.DECLARED : ParkingShiftStatus.CONFIRMED,
    declaredAt,
    confirmedAt: awaiting
      ? null
      : new Date(declaredAt.getTime() + between(rng, 8, 26) * 60 * MINUTE_MS),
    confirmedByIndex: awaiting ? null : nextAdmin() % options.adminCount,
    varianceAmount,
    note,
  };
}

function countOf(rng: () => number): { varianceAmount: number; note: string | null } {
  const roll = rng();
  if (roll < 0.68) return { varianceAmount: 0, note: null };
  if (roll < 0.86) {
    return {
      varianceAmount: -pick(rng, [20, 20, 50, 50, 100, 200]),
      note: pick(rng, SHORT_NOTES),
    };
  }
  return { varianceAmount: pick(rng, [10, 20, 20, 50]), note: pick(rng, OVER_NOTES) };
}


function groupByTerminal(shifts: PlannedShift[]): Map<TerminalKey, PlannedShift[]> {
  const byTerminal = new Map<TerminalKey, PlannedShift[]>();
  for (const shift of shifts) {
    const list = byTerminal.get(shift.terminal) ?? [];
    list.push(shift);
    byTerminal.set(shift.terminal, list);
  }
  for (const list of byTerminal.values()) {
    list.sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime());
  }
  return byTerminal;
}

function planStays(
  rng: () => number,
  now: Date,
  shifts: PlannedShift[],
  byTerminal: Map<TerminalKey, PlannedShift[]>,
  options: PlanOptions,
): PlannedStay[] {
  const stays: PlannedStay[] = [];
  let adminTurn = 0;

  for (const shift of shifts) {
    const availableVehicles = [...FLEET];
    for (let index = 0; index < shift.entries; index += 1) {
      const vehicle = availableVehicles.splice(
        Math.floor(rng() * availableVehicles.length),
        1,
      )[0];
      const entryAt = instantWithin(rng, now, shift);

      if (index === 0 && rng() < 0.085) {
        stays.push({
          plateNumber: vehicle.plate,
          vehicleTypeName: vehicle.type,
          entryAt,
          entryShiftKey: shift.key,
          entryAttendantIndex: shift.attendantIndex,
          exitAt: null,
          exitShiftKey: null,
          exitAttendantIndex: null,
          voidedAt: new Date(entryAt.getTime() + between(rng, 4, 45) * MINUTE_MS),
          voidedReason: pick(rng, VOID_REASONS),
          voidedByIndex: adminTurn++ % options.adminCount,
        });
        continue;
      }

      const leftAt = new Date(entryAt.getTime() + stayMinutes(rng) * MINUTE_MS);
      const keepInPark =
        shift.closedAt === null && index >= shift.entries - MAX_IN_PARK_VEHICLES;
      let exit = keepInPark
        ? null
        : resolveExit(rng, now, byTerminal.get(shift.terminal) ?? [], leftAt);
      if (!keepInPark && !exit) {
        exit = forceExit(rng, now, shift, entryAt);
      }

      stays.push({
        plateNumber: vehicle.plate,
        vehicleTypeName: vehicle.type,
        entryAt,
        entryShiftKey: shift.key,
        entryAttendantIndex: shift.attendantIndex,
        exitAt: exit?.at ?? null,
        exitShiftKey: exit?.shift.key ?? null,
        exitAttendantIndex: exit?.shift.attendantIndex ?? null,
        voidedAt: null,
        voidedReason: null,
        voidedByIndex: null,
      });
    }
  }

  return stays;
}

function forceExit(
  rng: () => number,
  now: Date,
  shift: PlannedShift,
  entryAt: Date,
): { at: Date; shift: PlannedShift } {
  const latestAt = shift.closedAt ?? now;
  const preferredAt = new Date(latestAt.getTime() - between(rng, 5, 35) * MINUTE_MS);
  const earliestAt = new Date(entryAt.getTime() + MINUTE_MS);
  const at = earliestAt >= latestAt ? latestAt : preferredAt > earliestAt ? preferredAt : earliestAt;
  return { at, shift };
}

function resolveExit(
  rng: () => number,
  now: Date,
  shifts: PlannedShift[],
  leftAt: Date,
): { at: Date; shift: PlannedShift } | null {
  if (leftAt > now) return null;

  const shift = shiftCovering(shifts, leftAt);
  if (!shift) return null;

  const at =
    shift.openedAt > leftAt
      ? new Date(shift.openedAt.getTime() + between(rng, 1, 20) * MINUTE_MS)
      : leftAt;

  return at > now ? null : { at, shift };
}

function instantWithin(rng: () => number, now: Date, shift: PlannedShift): Date {
  const closed = shift.closedAt?.getTime() ?? now.getTime();
  const window = Math.max(0, closed - shift.openedAt.getTime());
  if (window === 0) return shift.openedAt;
  const bias = rng() * rng();
  return new Date(shift.openedAt.getTime() + Math.floor(bias * window));
}

function stayMinutes(rng: () => number): number {
  const roll = rng();
  if (roll < 0.6) return between(rng, 25, 240);
  if (roll < 0.85) return between(rng, 240, 540);
  if (roll < 0.95) return between(rng, 9 * 60, 26 * 60);
  if (roll < 0.985) return between(rng, 2 * 24 * 60, 6 * 24 * 60);
  return between(rng, 6 * 24 * 60, 31 * 24 * 60);
}

function shiftCovering(shifts: PlannedShift[], at: Date): PlannedShift | null {
  for (const shift of shifts) {
    if (at < shift.openedAt) return shift;
    if (!shift.closedAt || at <= shift.closedAt) return shift;
  }
  return null;
}


export function manilaInstant(
  now: Date,
  dayOffset: number,
  hour: number,
  minute: number,
): Date {
  const day = new Date(now.getTime() + MANILA_OFFSET_MS - dayOffset * DAY_MS)
    .toISOString()
    .slice(0, 10);
  const clock = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return new Date(Date.parse(`${day}T${clock}:00.000Z`) - MANILA_OFFSET_MS);
}

function weekdayOf(now: Date, dayOffset: number): number {
  return new Date(now.getTime() + MANILA_OFFSET_MS - dayOffset * DAY_MS).getUTCDay();
}

function between(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick<T>(rng: () => number, values: readonly T[]): T {
  return values[Math.floor(rng() * values.length)];
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
