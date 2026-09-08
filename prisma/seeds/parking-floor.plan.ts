import { ParkingShiftStatus } from '@prisma/client';

import { MANILA_OFFSET_MS } from '../../src/common/utils/date.util';

/**
 * Two months of gate traffic, decided before a single row is written.
 *
 * Split from the writer on purpose. This half answers "which days traded, who
 * was on, when did each vehicle arrive and leave"; the writer prices what comes
 * out of it through the same `computeParkingFee` the API uses. Keeping the
 * shape here and the money there means the awkward invariants, one open till
 * per terminal, an exit that lands on a till that exists, a long stay whose
 * entry shift is a month old, are all testable without a database.
 *
 * Output is deterministic for a given `now`: the generator is seeded, so two
 * runs a minute apart lay down the same gate and a figure someone quoted from
 * the report is still there after a reseed.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;

/** Two months of history. Long enough for "last month" to be a full month. */
export const HISTORY_DAYS = 60;

/** Tills from the last two days sit unconfirmed, so the queue is never empty. */
const AWAITING_CONFIRM_DAYS = 2;

/**
 * A stretch mid-period where the gate was shut.
 *
 * Fixed rather than rolled, because whether a random closure lands at all
 * depends on where the weekends fall, and a fixture that only sometimes
 * contains an empty day only sometimes tests the empty state. This one is
 * always there, always in the middle, and wide enough to see on a chart.
 */
const CLOSURE = { fromDayOffset: 28, days: 3 };

export type TerminalKey = 'basement' | 'podium';
export type VehicleTypeName = 'Car' | 'Motorcycle' | 'Truck';

export interface PlannedShift {
  /** Stable handle a stay points at before the row has an id. */
  key: string;
  terminal: TerminalKey;
  attendantIndex: number;
  openedAt: Date;
  /** When the guard walked off. Null for the till still trading. */
  closedAt: Date | null;
  status: ParkingShiftStatus;
  declaredAt: Date | null;
  confirmedAt: Date | null;
  confirmedByIndex: number | null;
  /** The till's share of the day's arrivals. */
  entries: number;
  /**
   * Pesos the count came out by. Negative is short, positive is over, zero
   * balanced. Applied to whatever the till actually collected, so the variance
   * on the report is arithmetic a reader can check against the rows.
   */
  varianceAmount: number;
  note: string | null;
}

export interface PlannedStay {
  plateNumber: string;
  vehicleTypeName: VehicleTypeName;
  entryAt: Date;
  entryShiftKey: string;
  entryAttendantIndex: number;
  /** Set on a collected exit; null while the vehicle is still in park. */
  exitAt: Date | null;
  exitShiftKey: string | null;
  exitAttendantIndex: number | null;
  /** Set on a struck stay. A void is only ever an open stay, so never both. */
  voidedAt: Date | null;
  voidedReason: string | null;
  voidedByIndex: number | null;
}

export interface FloorPlan {
  shifts: PlannedShift[];
  stays: PlannedStay[];
}

/**
 * The regulars.
 *
 * A gate sees the same cars most weeks, so stays are drawn from a fixed roster
 * rather than invented per row. A plate that turns up eleven times in two
 * months is what makes the data read as a real building instead of a random
 * table, and it gives anyone testing plate search something to search for.
 */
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

/** What an admin actually types when striking a stay off the floor. */
const VOID_REASONS = [
  'Duplicate stub. The vehicle turned around at the barrier without entering.',
  'Stub printed twice for the same vehicle. This is the spare.',
  'Wrong plate keyed at entry. Re-issued under the correct one.',
  'Test stub printed while the attendant was checking the printer.',
  'Vehicle waved through by building security. Never took a bay.',
  'Wrong vehicle type selected at entry. Re-issued as a motorcycle.',
];

/** Why a till did not add up, written the way a guard writes it. */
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
  /** How many vehicles entered. Zero means the gate did not trade that day. */
  entries: number;
  /** A second gate is only worth staffing on a busy day. */
  podiumOpen: boolean;
}

/**
 * How busy a day is, by the day of the week it falls on.
 *
 * Weekdays carry the building's own traffic, Saturday runs light, and Sunday is
 * the day a gate is sometimes not worth opening at all. The closed days are the
 * point rather than an oversight: a report that has never met an empty day is
 * one nobody has checked the empty state of.
 */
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

// ── Tills ───────────────────────────────────────────────────────────────────

/**
 * Every till, oldest first, in its final state.
 *
 * Historical tills are laid down already declared or confirmed rather than
 * opened and then closed. Only today's basement till is OPEN, which is what
 * keeps this inside the one-open-shift-per-terminal index the database
 * enforces, and it is the till the Overview prices live.
 */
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

    // The day's arrivals, split across the tills that worked it. Morning takes
    // the largest share because that is when the building fills up.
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

/**
 * The till the gate is working right now.
 *
 * Anchored a few hours behind the clock rather than at an opening hour, because
 * a seed run at two in the morning would otherwise leave the Overview with no
 * open shift and no vehicles on the floor, which is the one state the page
 * exists to show. Exactly one, which is also what the one-OPEN-shift-per-
 * terminal index in the database allows.
 */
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
    openedAt: new Date(now.getTime() - between(rng, 3, 7) * 60 * 60 * 1000),
    closedAt: null,
    entries: between(rng, 5, 10),
    status: ParkingShiftStatus.OPEN,
    declaredAt: null,
    confirmedAt: null,
    confirmedByIndex: null,
    varianceAmount: 0,
    note: null,
  };
}

/**
 * How a finished till was handed over, and whether anyone has signed it off.
 *
 * The last two days stay DECLARED so the confirm queue on the Overview is not
 * empty, and everything older is CONFIRMED by one of the admins. Most tills
 * balance; the ones that do not are split between short and over, because a
 * guard handing in more than the tape says is as much a counting failure as one
 * handing in less.
 */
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

// ── Stays ───────────────────────────────────────────────────────────────────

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

/**
 * The vehicles, hung off the till they arrived on.
 *
 * An exit is placed on whichever till at the same gate was trading when the
 * driver came back, which is what a handheld does: the guard on duty collects,
 * whoever that is. A stay whose exit falls past the last till simply has not
 * left yet, and that is where the in-park list comes from rather than from a
 * separate fixture.
 */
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
    for (let index = 0; index < shift.entries; index += 1) {
      const vehicle = pick(rng, FLEET);
      const entryAt = instantWithin(rng, now, shift);

      // One stay in roughly every twelfth till is struck off instead of
      // collected. A void is an admin correction to an open stay, so it never
      // carries an exit or a fee.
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
      const exit = resolveExit(rng, now, byTerminal.get(shift.terminal) ?? [], leftAt);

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

/**
 * When the vehicle actually got out, and whose till took the money.
 *
 * Two things push an exit later than the driver intended. A stay that runs past
 * the last till of the day cannot be collected until the gate reopens, so it is
 * moved to just after that opening rather than being recorded against a till
 * that had not started; and nothing at all is collected after `now`, because a
 * fixture that books tomorrow's takings is a fixture that lies to the report.
 *
 * Null means the vehicle is still in the park, which is where the in-park list
 * comes from rather than from a separate fixture.
 */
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

/**
 * Where an arrival lands in the till's window.
 *
 * Squared towards the front of the shift, because arrivals cluster after the
 * gate opens rather than spreading evenly across eight hours, and because a
 * vehicle arriving in the last minute of a till never gets to leave on it. The
 * till still trading is capped at the present: nothing has arrived yet at an
 * hour that has not come round.
 */
function instantWithin(rng: () => number, now: Date, shift: PlannedShift): Date {
  const closed = shift.closedAt?.getTime() ?? now.getTime();
  const window = Math.max(MINUTE_MS, closed - shift.openedAt.getTime());
  const bias = rng() * rng();
  return new Date(shift.openedAt.getTime() + Math.floor(bias * window));
}

/**
 * How long the vehicle stayed.
 *
 * Weighted to the short end, where a gate makes most of its money, with a tail
 * that reaches far enough to exercise the whole rate board: an overnight stay
 * prices on Daily, a week away prices on Weekly, and the handful of long-term
 * parkers price on Monthly. Without the tail those three rows on the board are
 * never once used and nobody finds out whether they work.
 */
function stayMinutes(rng: () => number): number {
  const roll = rng();
  if (roll < 0.6) return between(rng, 25, 240);
  if (roll < 0.85) return between(rng, 240, 540);
  if (roll < 0.95) return between(rng, 9 * 60, 26 * 60);
  if (roll < 0.985) return between(rng, 2 * 24 * 60, 6 * 24 * 60);
  return between(rng, 6 * 24 * 60, 31 * 24 * 60);
}

/**
 * The till on duty when the driver came back, or the next one to open after
 * that. Null once the exit runs past the last till, which is a vehicle that is
 * still in the park.
 */
function shiftCovering(shifts: PlannedShift[], at: Date): PlannedShift | null {
  for (const shift of shifts) {
    if (at < shift.openedAt) return shift;
    if (!shift.closedAt || at <= shift.closedAt) return shift;
  }
  return null;
}

// ── Clocks and dice ─────────────────────────────────────────────────────────

/**
 * A wall-clock time on a Manila day, as the instant it actually happened.
 *
 * Shifts are described in the hours a guard works, and reports bucket by the
 * Manila day. Building these off UTC would put a 6am opening on the previous
 * calendar day for the eight hours that matter most.
 */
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

/** 0 is Sunday, on the Manila calendar rather than the server's. */
function weekdayOf(now: Date, dayOffset: number): number {
  return new Date(now.getTime() + MANILA_OFFSET_MS - dayOffset * DAY_MS).getUTCDay();
}

function between(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick<T>(rng: () => number, values: readonly T[]): T {
  return values[Math.floor(rng() * values.length)];
}

/**
 * Seeded generator, so the fixture is the same gate every time it is laid down.
 * `Math.random` would make every reseed a different building, and a figure
 * quoted off a report yesterday would be gone today.
 */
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
