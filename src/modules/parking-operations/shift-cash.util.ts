import { ParkingSessionStatus, PaymentMethod, Prisma } from '@prisma/client';

import type { withTenantContext } from '../../core/database/tenant-context';

const ZERO = new Prisma.Decimal(0);

/** Paid exits a shift collected in cash: the gate's part of the drawer. */
export function shiftGateCashWhere(shiftIds: string[]): Prisma.ParkingSessionWhereInput {
  return { exitShiftId: { in: shiftIds }, status: ParkingSessionStatus.PAID, paymentMethod: PaymentMethod.CASH };
}

/** Paid exits a shift collected online. They never reach the drawer. */
export function shiftNonCashWhere(shiftIds: string[]): Prisma.ParkingSessionWhereInput {
  return { exitShiftId: { in: shiftIds }, status: ParkingSessionStatus.PAID, paymentMethod: PaymentMethod.ONLINE };
}

/** Exit fees one shift took into one payment destination. */
export interface ShiftNonCashLine {
  destinationId: string;
  /** The destination's current name. */
  destinationName: string;
  exits: number;
  amount: string;
}

export interface ShiftNonCash {
  nonCashTotal: string;
  /** Highest amount first. */
  nonCash: ShiftNonCashLine[];
}

/** One row of a `groupBy(['exitShiftId', 'paymentDestinationId'])` over {@link shiftNonCashWhere}. */
export interface ShiftNonCashGroup {
  exitShiftId: string | null;
  paymentDestinationId: string | null;
  _sum: { feeAmount: Prisma.Decimal | null };
  _count: { _all: number };
}

export const NO_NON_CASH: ShiftNonCash = { nonCashTotal: '0.00', nonCash: [] };

/**
 * Non-cash exit fees per shift, one line per destination. A destination renamed mid-shift
 * stays one line, under its current name from `destinationNames`.
 */
export function nonCashByShift(
  groups: ShiftNonCashGroup[],
  destinationNames: ReadonlyMap<string, string>,
): Map<string, ShiftNonCash> {
  const lines = new Map<string, { destinationId: string; exits: number; amount: Prisma.Decimal }[]>();
  for (const group of groups) {
    if (!group.exitShiftId || !group.paymentDestinationId) continue;
    const shiftLines = lines.get(group.exitShiftId) ?? [];
    shiftLines.push({
      destinationId: group.paymentDestinationId,
      exits: group._count._all,
      amount: group._sum.feeAmount ?? ZERO,
    });
    lines.set(group.exitShiftId, shiftLines);
  }

  return new Map(
    [...lines].map(([shiftId, shiftLines]) => [
      shiftId,
      {
        nonCashTotal: shiftLines.reduce((sum, line) => sum.plus(line.amount), ZERO).toFixed(2),
        nonCash: shiftLines
          .sort((a, b) => b.amount.comparedTo(a.amount))
          .map((line) => ({
            destinationId: line.destinationId,
            destinationName: destinationNames.get(line.destinationId) ?? 'Payment destination',
            exits: line.exits,
            amount: line.amount.toFixed(2),
          })),
      },
    ]),
  );
}

/** Non-cash exit fees for each of `shiftIds` that took any. Read through the tenant client. */
export async function loadShiftNonCash(
  client: ReturnType<typeof withTenantContext>,
  shiftIds: string[],
): Promise<Map<string, ShiftNonCash>> {
  if (shiftIds.length === 0) return new Map();
  const groups = await client.parkingSession.groupBy({
    by: ['exitShiftId', 'paymentDestinationId'],
    where: shiftNonCashWhere(shiftIds),
    _sum: { feeAmount: true },
    _count: { _all: true },
  });
  const destinationIds = [...new Set(groups.flatMap((group) => group.paymentDestinationId ?? []))];
  const destinations =
    destinationIds.length === 0
      ? []
      : await client.paymentDestination.findMany({
          where: { id: { in: destinationIds } },
          select: { id: true, displayName: true },
        });
  return nonCashByShift(groups, new Map(destinations.map((destination) => [destination.id, destination.displayName])));
}

/** Cash monthly-pass money that passed through one shift's drawer. */
export interface ShiftPassCash {
  /** CASH pass payments taken on the shift. */
  passCash: Prisma.Decimal;
  /** Refunds recorded against those payments, up to the declaration once the shift is declared. */
  passRefunds: Prisma.Decimal;
}

export interface ShiftCashBreakdown extends ShiftPassCash {
  gateCash: Prisma.Decimal;
  expectedCash: Prisma.Decimal;
}

/** Read with {@link SHIFT_PASS_PAYMENT_SELECT} from {@link shiftPassPaymentsWhere}. */
export interface ShiftPassPaymentRow {
  shiftId: string | null;
  amount: Prisma.Decimal;
  refunds: { amount: Prisma.Decimal; createdAt: Date }[];
}

export const SHIFT_PASS_PAYMENT_SELECT = {
  shiftId: true,
  amount: true,
  refunds: { select: { amount: true, createdAt: true } },
} satisfies Prisma.ParkingPassPaymentSelect;

export function shiftPassPaymentsWhere(shiftIds: string[]): Prisma.ParkingPassPaymentWhereInput {
  return { shiftId: { in: shiftIds }, method: PaymentMethod.CASH };
}

/**
 * Cash pass payments per shift, net of their refunds. A refund made after the attendant
 * declared does not move that shift's figure, since the declared cash was counted before it.
 */
export function sumPassCashByShift(
  payments: ShiftPassPaymentRow[],
  shifts: { id: string; declaredAt: Date | null }[],
): Map<string, ShiftPassCash> {
  const declaredAt = new Map(shifts.map((shift) => [shift.id, shift.declaredAt]));
  const totals = new Map<string, ShiftPassCash>();
  for (const payment of payments) {
    if (!payment.shiftId || !declaredAt.has(payment.shiftId)) continue;
    const cutoff = declaredAt.get(payment.shiftId) ?? null;
    const refunded = payment.refunds
      .filter((refund) => cutoff === null || refund.createdAt.getTime() <= cutoff.getTime())
      .reduce((sum, refund) => sum.plus(refund.amount), ZERO);
    const current = totals.get(payment.shiftId) ?? { passCash: ZERO, passRefunds: ZERO };
    totals.set(payment.shiftId, {
      passCash: current.passCash.plus(payment.amount),
      passRefunds: current.passRefunds.plus(refunded),
    });
  }
  return totals;
}

/** Live expected cash for open shifts, by id: cash gate fees plus cash pass payments, less their refunds. */
export async function loadRunningCash(
  client: ReturnType<typeof withTenantContext>,
  openShiftIds: string[],
): Promise<Map<string, Prisma.Decimal>> {
  if (openShiftIds.length === 0) return new Map();

  const [grouped, passPayments] = await Promise.all([
    client.parkingSession.groupBy({
      by: ['exitShiftId'],
      where: shiftGateCashWhere(openShiftIds),
      _sum: { feeAmount: true },
    }),
    client.parkingPassPayment.findMany({
      where: shiftPassPaymentsWhere(openShiftIds),
      select: SHIFT_PASS_PAYMENT_SELECT,
    }),
  ]);
  const gateByShift = new Map(
    grouped.flatMap((row) => (row.exitShiftId ? [[row.exitShiftId, row._sum.feeAmount] as const] : [])),
  );
  const passByShift = sumPassCashByShift(
    passPayments,
    openShiftIds.map((id) => ({ id, declaredAt: null })),
  );
  return new Map(
    openShiftIds.map((id) => [id, shiftCashBreakdown(gateByShift.get(id) ?? null, passByShift.get(id)).expectedCash]),
  );
}

/** Expected cash in the drawer: cash gate fees on paid exits, plus cash pass payments, less their refunds. */
export function shiftCashBreakdown(gateCash: Prisma.Decimal | null, pass: ShiftPassCash | undefined): ShiftCashBreakdown {
  const gate = gateCash ?? ZERO;
  const passCash = pass?.passCash ?? ZERO;
  const passRefunds = pass?.passRefunds ?? ZERO;
  return { gateCash: gate, passCash, passRefunds, expectedCash: gate.plus(passCash).minus(passRefunds) };
}
