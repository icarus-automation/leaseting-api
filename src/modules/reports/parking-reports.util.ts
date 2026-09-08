import { ParkingShiftStatus, Prisma } from '@prisma/client';

import { manilaDateOnly } from '../../common/utils/date.util';
import { manilaTimestampLabel } from './report-format.util';

/**
 * Shaping and totals for the three gate-cash reports.
 *
 * Pure on purpose. Every figure here is arithmetic over rows the service has
 * already fetched, which makes the awkward cases testable without a database:
 * a shift with no exits, a void by a user who has since been deleted, a window
 * with nothing in it.
 *
 * Money is `Prisma.Decimal` throughout and only becomes a string at the edge.
 * A report that quotes a total the rows underneath it cannot reproduce is
 * worse than no report, and floating point is the usual way that happens.
 */

const ZERO = new Prisma.Decimal(0);

/** Where a row lands when the column it groups by is null. */
const UNASSIGNED = 'unassigned';

// ── Parking Revenue ─────────────────────────────────────────────────────────

/** One collected exit, flattened out of its relations. */
export interface PaidExit {
  id: string;
  exitAt: Date;
  billedMinutes: number;
  feeAmount: Prisma.Decimal;
  propertyId: string;
  propertyName: string;
  terminalId: string;
  terminalName: string;
  vehicleTypeId: string;
  vehicleTypeName: string;
  /** Null only if the attendant's account was deleted after the exit. */
  attendantId: string | null;
  attendantName: string | null;
  shiftId: string | null;
  shiftOpenedAt: Date | null;
  /** The plan name snapshotted at exit, not the plan's name today. */
  ratePlanName: string | null;
}

/** How the revenue table is sliced. All seven ship in one response. */
export type ParkingRevenueGrouping =
  | 'day'
  | 'property'
  | 'terminal'
  | 'attendant'
  | 'vehicle-type'
  | 'rate-plan'
  | 'shift';

export interface ParkingRevenueGroupRow {
  /** Stable within its breakdown: an id, or the ISO date for `day`. */
  key: string;
  label: string;
  /** The context that disambiguates the label, e.g. a terminal's property. */
  sublabel: string | null;
  exits: number;
  collected: string;
  billedMinutes: number;
  averageFee: string;
  /** Percent of the period's cash, one decimal. */
  share: number;
}

export interface ParkingRevenueTotals {
  exits: number;
  collected: string;
  billedMinutes: number;
  averageFee: string;
  averageStayMinutes: number;
}

export interface ParkingRevenueReport {
  /** The resolved window, echoed back so the printout can be labelled. */
  from: string;
  to: string;
  totals: ParkingRevenueTotals;
  breakdowns: Record<ParkingRevenueGrouping, ParkingRevenueGroupRow[]>;
}

/**
 * Every breakdown is built from the same list of exits, so each one totals to
 * the same cash as the tiles above it. A row whose grouping column is null is
 * bucketed rather than dropped. A deleted attendant must not quietly make a
 * period's takings smaller than the period's takings.
 */
export function buildParkingRevenueReport(
  exits: PaidExit[],
  window: { from: string; to: string },
): ParkingRevenueReport {
  const collected = sumFees(exits);
  const billedMinutes = exits.reduce((sum, exit) => sum + exit.billedMinutes, 0);

  return {
    from: window.from,
    to: window.to,
    totals: {
      exits: exits.length,
      collected: collected.toFixed(2),
      billedMinutes,
      averageFee: average(collected, exits.length).toFixed(2),
      averageStayMinutes: exits.length === 0 ? 0 : Math.round(billedMinutes / exits.length),
    },
    breakdowns: {
      day: group(exits, collected, dayKey, 'key'),
      property: group(exits, collected, propertyKey, 'collected'),
      terminal: group(exits, collected, terminalKey, 'collected'),
      attendant: group(exits, collected, attendantKey, 'collected'),
      'vehicle-type': group(exits, collected, vehicleTypeKey, 'collected'),
      'rate-plan': group(exits, collected, ratePlanKey, 'collected'),
      shift: group(exits, collected, shiftKey, 'collected'),
    },
  };
}

interface GroupKey {
  key: string;
  label: string;
  sublabel: string | null;
}

const dayKey = (exit: PaidExit): GroupKey => {
  const day = manilaDateOnly(exit.exitAt);
  return { key: day, label: day, sublabel: null };
};

const propertyKey = (exit: PaidExit): GroupKey => ({
  key: exit.propertyId,
  label: exit.propertyName,
  sublabel: null,
});

const terminalKey = (exit: PaidExit): GroupKey => ({
  key: exit.terminalId,
  label: exit.terminalName,
  sublabel: exit.propertyName,
});

const attendantKey = (exit: PaidExit): GroupKey => ({
  key: exit.attendantId ?? UNASSIGNED,
  label: exit.attendantName ?? 'Attendant no longer on file',
  sublabel: null,
});

const vehicleTypeKey = (exit: PaidExit): GroupKey => ({
  key: exit.vehicleTypeId,
  label: exit.vehicleTypeName,
  sublabel: null,
});

/**
 * Grouped by the name snapshotted on the row rather than by the plan's id.
 *
 * A plan renamed or repriced since the exit must not restate what was charged,
 * and two exits billed under the same name belong together even if one of those
 * plans has since been deleted. This reports what drivers were actually charged
 * under, which is the point of asking.
 */
const ratePlanKey = (exit: PaidExit): GroupKey => ({
  key: exit.ratePlanName ?? UNASSIGNED,
  label: exit.ratePlanName ?? 'Rate plan not recorded',
  sublabel: null,
});

const shiftKey = (exit: PaidExit): GroupKey =>
  exit.shiftId && exit.shiftOpenedAt
    ? {
        key: exit.shiftId,
        label: exit.terminalName + ' · ' + manilaTimestampLabel(exit.shiftOpenedAt),
        sublabel: exit.attendantName,
      }
    : { key: UNASSIGNED, label: 'Shift not recorded', sublabel: null };

interface Bucket {
  label: string;
  sublabel: string | null;
  exits: number;
  collected: Prisma.Decimal;
  billedMinutes: number;
}

/**
 * `day` orders by its key so the period reads forwards; every other breakdown
 * orders by cash, because the question those answer is which gate, guard, or
 * vehicle brought the money in. Ties fall back to the label so two identical
 * totals never swap places between runs of the same report.
 */
function group(
  exits: PaidExit[],
  total: Prisma.Decimal,
  keyOf: (exit: PaidExit) => GroupKey,
  order: 'key' | 'collected',
): ParkingRevenueGroupRow[] {
  const buckets = new Map<string, Bucket>();

  for (const exit of exits) {
    const { key, label, sublabel } = keyOf(exit);
    const bucket = buckets.get(key) ?? {
      label,
      sublabel,
      exits: 0,
      collected: ZERO,
      billedMinutes: 0,
    };
    bucket.exits += 1;
    bucket.collected = bucket.collected.plus(exit.feeAmount);
    bucket.billedMinutes += exit.billedMinutes;
    buckets.set(key, bucket);
  }

  return [...buckets.entries()]
    .map(([key, bucket]) => ({
      key,
      label: bucket.label,
      sublabel: bucket.sublabel,
      exits: bucket.exits,
      collected: bucket.collected.toFixed(2),
      billedMinutes: bucket.billedMinutes,
      averageFee: average(bucket.collected, bucket.exits).toFixed(2),
      share: percentOf(bucket.collected, total),
    }))
    .sort((a, b) =>
      order === 'key'
        ? a.key.localeCompare(b.key)
        : Number(b.collected) - Number(a.collected) || a.label.localeCompare(b.label),
    );
}

// ── Shift Cash Variance ─────────────────────────────────────────────────────

/** Anything other than an exact match is called out, in either direction. */
export type ShiftVarianceState = 'balanced' | 'short' | 'over';

export interface ShiftCashRow {
  shiftId: string;
  /** DECLARED is a till still waiting on an admin; CONFIRMED is signed off. */
  status: ParkingShiftStatus;
  propertyId: string;
  propertyName: string;
  terminalId: string;
  terminalName: string;
  attendantId: string;
  attendantName: string;
  openedAt: Date;
  declaredAt: Date;
  confirmedAt: Date | null;
  confirmedByName: string | null;
  /** Snapshotted when the guard declared, never re-derived. */
  expectedCash: string;
  declaredCash: string;
  /** Declared minus expected. Negative is short, positive is over. */
  variance: string;
  state: ShiftVarianceState;
  /** Collected exits that landed on this till: what expected was built from. */
  paidExits: number;
  note: string | null;
}

export interface ShiftCashTotals {
  shifts: number;
  expected: string;
  declared: string;
  /** Declared less expected across the period: the net the books are out by. */
  variance: string;
  /** Shortfalls and overages kept apart: they cancel in the net and must not. */
  shortAmount: string;
  overAmount: string;
  shortCount: number;
  overCount: number;
  balancedCount: number;
  awaitingConfirm: number;
  confirmed: number;
}

export interface ShiftCashVarianceReport {
  from: string;
  to: string;
  totals: ShiftCashTotals;
  rows: ShiftCashRow[];
}

/** A declared till, flattened, with the exit count that backs its expected. */
export interface DeclaredShift {
  id: string;
  status: ParkingShiftStatus;
  openedAt: Date;
  declaredAt: Date;
  confirmedAt: Date | null;
  confirmedByName: string | null;
  expectedCash: Prisma.Decimal;
  declaredCash: Prisma.Decimal;
  note: string | null;
  propertyId: string;
  propertyName: string;
  terminalId: string;
  terminalName: string;
  attendantId: string;
  attendantName: string;
  paidExits: number;
}

/**
 * Shortfalls and overages are summed separately as well as netted.
 *
 * A period where one guard is a thousand short and another a thousand over
 * nets to zero, and reporting only the net would describe that as a clean
 * month. It is two counting failures, and the two gross figures are what say
 * so.
 */
export function buildShiftCashVarianceReport(
  shifts: DeclaredShift[],
  window: { from: string; to: string },
): ShiftCashVarianceReport {
  const rows = shifts.map(toShiftCashRow).sort(compareShiftRows);

  let expected = ZERO;
  let declared = ZERO;
  let shortAmount = ZERO;
  let overAmount = ZERO;
  const counts = { balanced: 0, short: 0, over: 0 };

  for (const row of rows) {
    expected = expected.plus(row.expectedCash);
    declared = declared.plus(row.declaredCash);
    counts[row.state] += 1;
    if (row.state === 'short') {
      shortAmount = shortAmount.plus(new Prisma.Decimal(row.variance).abs());
    }
    if (row.state === 'over') overAmount = overAmount.plus(row.variance);
  }

  return {
    from: window.from,
    to: window.to,
    totals: {
      shifts: rows.length,
      expected: expected.toFixed(2),
      declared: declared.toFixed(2),
      variance: declared.minus(expected).toFixed(2),
      shortAmount: shortAmount.toFixed(2),
      overAmount: overAmount.toFixed(2),
      shortCount: counts.short,
      overCount: counts.over,
      balancedCount: counts.balanced,
      awaitingConfirm: rows.filter((row) => row.status === ParkingShiftStatus.DECLARED).length,
      confirmed: rows.filter((row) => row.status === ParkingShiftStatus.CONFIRMED).length,
    },
    rows,
  };
}

function toShiftCashRow(shift: DeclaredShift): ShiftCashRow {
  const variance = shift.declaredCash.minus(shift.expectedCash);
  return {
    shiftId: shift.id,
    status: shift.status,
    propertyId: shift.propertyId,
    propertyName: shift.propertyName,
    terminalId: shift.terminalId,
    terminalName: shift.terminalName,
    attendantId: shift.attendantId,
    attendantName: shift.attendantName,
    openedAt: shift.openedAt,
    declaredAt: shift.declaredAt,
    confirmedAt: shift.confirmedAt,
    confirmedByName: shift.confirmedByName,
    expectedCash: shift.expectedCash.toFixed(2),
    declaredCash: shift.declaredCash.toFixed(2),
    variance: variance.toFixed(2),
    state: varianceState(variance),
    paidExits: shift.paidExits,
    note: shift.note,
  };
}

function varianceState(variance: Prisma.Decimal): ShiftVarianceState {
  if (variance.isZero()) return 'balanced';
  return variance.isNegative() ? 'short' : 'over';
}

/**
 * Off tills first, largest gap first, then the balanced ones newest first.
 *
 * The report exists to be worked top-down: a reader who never scrolls past the
 * first screen should still have seen every till that did not add up.
 */
function compareShiftRows(a: ShiftCashRow, b: ShiftCashRow): number {
  const gap = Math.abs(Number(b.variance)) - Math.abs(Number(a.variance));
  if (gap !== 0) return gap;
  return b.declaredAt.getTime() - a.declaredAt.getTime();
}

// ── Void Audit ──────────────────────────────────────────────────────────────

export interface ParkingVoidRow {
  sessionId: string;
  ticketCode: string;
  plateNumber: string;
  entryAt: Date;
  voidedAt: Date;
  /** How long the stub had been open when it was struck. */
  minutesInPark: number;
  propertyId: string;
  propertyName: string;
  terminalId: string;
  terminalName: string;
  vehicleTypeName: string;
  entryAttendantName: string;
  voidedById: string | null;
  voidedByName: string;
  reason: string;
}

export interface ParkingVoidActorRow {
  actorId: string;
  actorName: string;
  voids: number;
  /** Percent of the period's voids, one decimal. */
  share: number;
}

export interface ParkingVoidReport {
  from: string;
  to: string;
  totals: {
    voids: number;
    actors: number;
    terminals: number;
    averageMinutesInPark: number;
  };
  byActor: ParkingVoidActorRow[];
  rows: ParkingVoidRow[];
}

/** A voided stay, flattened. Fees are absent because one was never charged. */
export interface VoidedSession {
  id: string;
  ticketCode: string;
  plateNumber: string;
  entryAt: Date;
  voidedAt: Date;
  reason: string | null;
  propertyId: string;
  propertyName: string;
  terminalId: string;
  terminalName: string;
  vehicleTypeName: string;
  entryAttendantName: string;
  voidedById: string | null;
  voidedByName: string | null;
}

/**
 * There is no money column here and that is not an omission. A void strikes an
 * open stay, which by definition was never priced and never collected on, so
 * any peso figure on this page would be one this system invented. What a void
 * costs is the stay it erased; the audit is who erased it, when, and why.
 */
export function buildParkingVoidReport(
  voids: VoidedSession[],
  window: { from: string; to: string },
): ParkingVoidReport {
  const rows = voids.map(toVoidRow).sort((a, b) => b.voidedAt.getTime() - a.voidedAt.getTime());
  const minutes = rows.reduce((sum, row) => sum + row.minutesInPark, 0);

  return {
    from: window.from,
    to: window.to,
    totals: {
      voids: rows.length,
      actors: new Set(rows.map((row) => row.voidedById ?? row.voidedByName)).size,
      terminals: new Set(rows.map((row) => row.terminalId)).size,
      averageMinutesInPark: rows.length === 0 ? 0 : Math.round(minutes / rows.length),
    },
    byActor: groupVoidsByActor(rows),
    rows,
  };
}

const MINUTE_MS = 60_000;

function toVoidRow(session: VoidedSession): ParkingVoidRow {
  return {
    sessionId: session.id,
    ticketCode: session.ticketCode,
    plateNumber: session.plateNumber,
    entryAt: session.entryAt,
    voidedAt: session.voidedAt,
    minutesInPark: Math.max(
      0,
      Math.floor((session.voidedAt.getTime() - session.entryAt.getTime()) / MINUTE_MS),
    ),
    propertyId: session.propertyId,
    propertyName: session.propertyName,
    terminalId: session.terminalId,
    terminalName: session.terminalName,
    vehicleTypeName: session.vehicleTypeName,
    entryAttendantName: session.entryAttendantName,
    voidedById: session.voidedById,
    // A deleted account nulls the relation but leaves the void standing. The
    // row still has to name someone; a blank would read as "nobody did this".
    voidedByName: session.voidedByName ?? 'Account no longer on file',
    reason: session.reason?.trim() || 'No reason recorded',
  };
}

function groupVoidsByActor(rows: ParkingVoidRow[]): ParkingVoidActorRow[] {
  const counts = new Map<string, { actorName: string; voids: number }>();
  for (const row of rows) {
    const key = row.voidedById ?? UNASSIGNED;
    const actor = counts.get(key) ?? { actorName: row.voidedByName, voids: 0 };
    actor.voids += 1;
    counts.set(key, actor);
  }

  return [...counts.entries()]
    .map(([actorId, actor]) => ({
      actorId,
      actorName: actor.actorName,
      voids: actor.voids,
      share: rows.length === 0 ? 0 : round1((actor.voids / rows.length) * 100),
    }))
    .sort((a, b) => b.voids - a.voids || a.actorName.localeCompare(b.actorName));
}

// ── Shared arithmetic ───────────────────────────────────────────────────────

function sumFees(exits: PaidExit[]): Prisma.Decimal {
  return exits.reduce((sum, exit) => sum.plus(exit.feeAmount), ZERO);
}

function average(total: Prisma.Decimal, count: number): Prisma.Decimal {
  return count === 0 ? ZERO : total.dividedBy(count);
}

function percentOf(part: Prisma.Decimal, total: Prisma.Decimal): number {
  if (total.isZero()) return 0;
  return round1(part.dividedBy(total).times(100).toNumber());
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
