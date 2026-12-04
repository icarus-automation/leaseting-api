import { ParkingShiftStatus, PaymentMethod, Prisma } from '@prisma/client';

import { manilaDateOnly } from '../../common/utils/date.util';
import { ParkingRevenueLine, PassMoneyTotals, parkingRevenueLines } from './parking-pass-reports.util';
import { manilaTimestampLabel } from './report-format.util';


const ZERO = new Prisma.Decimal(0);

const UNASSIGNED = 'unassigned';
const MONTHLY_PASS = 'monthly-pass';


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
  attendantId: string | null;
  attendantName: string | null;
  shiftId: string | null;
  shiftOpenedAt: Date | null;
  ratePlanName: string | null;
  /** The attendant charged a plan that cost more than the best rate. */
  ratePlanOverridden: boolean;
  paymentMethod: PaymentMethod;
  passId: string | null;
}

export type ParkingRevenueGrouping =
  | 'day'
  | 'property'
  | 'terminal'
  | 'attendant'
  | 'vehicle-type'
  | 'rate-plan'
  | 'shift';

export interface ParkingRevenueGroupRow {
  key: string;
  label: string;
  sublabel: string | null;
  exits: number;
  collected: string;
  billedMinutes: number;
  averageFee: string;
  share: number;
  /** Exits in the row charged a plan above the best rate. */
  overridden: number;
}

export interface ParkingRevenueTotals {
  exits: number;
  collected: string;
  /** The part of `collected` taken through a payment destination rather than in cash. */
  nonCashCollected: string;
  billedMinutes: number;
  averageFee: string;
  averageStayMinutes: number;
  /** Exits charged a plan above the best rate. */
  overridden: number;
}

export interface ParkingRevenueReport {
  from: string;
  to: string;
  /** Gate fees only: `totals` and `breakdowns` describe paid exits. */
  totals: ParkingRevenueTotals;
  breakdowns: Record<ParkingRevenueGrouping, ParkingRevenueGroupRow[]>;
  /** Gate fees beside monthly pass payments and pass refunds in the same window. */
  lines: ParkingRevenueLine[];
  /** The lines added up: gate fees plus pass payments, less pass refunds. */
  net: string;
}

const NO_PASS_MONEY: PassMoneyTotals = { payments: 0, collected: '0.00', refunds: 0, refunded: '0.00', net: '0.00' };

export function buildParkingRevenueReport(
  exits: PaidExit[],
  window: { from: string; to: string },
  passMoney: PassMoneyTotals = NO_PASS_MONEY,
): ParkingRevenueReport {
  const collected = sumFees(exits);
  const billedMinutes = exits.reduce((sum, exit) => sum + exit.billedMinutes, 0);

  return {
    ...parkingRevenueLines({ exits: exits.length, collected }, passMoney),
    from: window.from,
    to: window.to,
    totals: {
      exits: exits.length,
      collected: collected.toFixed(2),
      nonCashCollected: sumFees(exits.filter((exit) => exit.paymentMethod !== PaymentMethod.CASH)).toFixed(2),
      billedMinutes,
      averageFee: average(collected, exits.length).toFixed(2),
      averageStayMinutes: exits.length === 0 ? 0 : Math.round(billedMinutes / exits.length),
      overridden: countOverridden(exits),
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

/** An exit its pass covered was priced by no rate plan. */
const ratePlanKey = (exit: PaidExit): GroupKey => {
  if (!exit.ratePlanName && exit.passId) return { key: MONTHLY_PASS, label: 'Monthly pass', sublabel: null };
  return {
    key: exit.ratePlanName ?? UNASSIGNED,
    label: exit.ratePlanName ?? 'Rate plan not recorded',
    sublabel: null,
  };
};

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
  overridden: number;
}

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
      overridden: 0,
    };
    bucket.exits += 1;
    bucket.collected = bucket.collected.plus(exit.feeAmount);
    bucket.billedMinutes += exit.billedMinutes;
    if (exit.ratePlanOverridden) bucket.overridden += 1;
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
      overridden: bucket.overridden,
    }))
    .sort((a, b) =>
      order === 'key'
        ? a.key.localeCompare(b.key)
        : Number(b.collected) - Number(a.collected) || a.label.localeCompare(b.label),
    );
}


export type ShiftVarianceState = 'balanced' | 'short' | 'over';

export interface ShiftCashRow {
  shiftId: string;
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
  expectedCash: string;
  declaredCash: string;
  /** Declared less expected: what the attendant said against what the drawer should hold. */
  variance: string;
  state: ShiftVarianceState;
  /** The cash the supervisor counted when verifying; null until verified, and on shifts confirmed before counting was recorded. */
  receivedCash: string | null;
  /** Received less declared; null when nothing was counted. */
  receivedVariance: string | null;
  verifyNote: string | null;
  /** Exits paid through a payment destination: never part of expected cash. */
  nonCashCollected: string;
  paidExits: number;
  note: string | null;
}

export interface ShiftCashTotals {
  shifts: number;
  expected: string;
  declared: string;
  variance: string;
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

export interface DeclaredShift {
  id: string;
  status: ParkingShiftStatus;
  openedAt: Date;
  declaredAt: Date;
  confirmedAt: Date | null;
  confirmedByName: string | null;
  expectedCash: Prisma.Decimal;
  declaredCash: Prisma.Decimal;
  receivedCash: Prisma.Decimal | null;
  verifyNote: string | null;
  nonCashCollected: Prisma.Decimal;
  note: string | null;
  propertyId: string;
  propertyName: string;
  terminalId: string;
  terminalName: string;
  attendantId: string;
  attendantName: string;
  paidExits: number;
}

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
    receivedCash: shift.receivedCash?.toFixed(2) ?? null,
    receivedVariance: shift.receivedCash?.minus(shift.declaredCash).toFixed(2) ?? null,
    verifyNote: shift.verifyNote,
    nonCashCollected: shift.nonCashCollected.toFixed(2),
    paidExits: shift.paidExits,
    note: shift.note,
  };
}

function varianceState(variance: Prisma.Decimal): ShiftVarianceState {
  if (variance.isZero()) return 'balanced';
  return variance.isNegative() ? 'short' : 'over';
}

function compareShiftRows(a: ShiftCashRow, b: ShiftCashRow): number {
  const gap = Math.abs(Number(b.variance)) - Math.abs(Number(a.variance));
  if (gap !== 0) return gap;
  return b.declaredAt.getTime() - a.declaredAt.getTime();
}


export interface ParkingVoidRow {
  sessionId: string;
  ticketCode: string;
  plateNumber: string;
  entryAt: Date;
  voidedAt: Date;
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


function sumFees(exits: PaidExit[]): Prisma.Decimal {
  return exits.reduce((sum, exit) => sum.plus(exit.feeAmount), ZERO);
}

function countOverridden(exits: PaidExit[]): number {
  return exits.filter((exit) => exit.ratePlanOverridden).length;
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
