import { PaymentMethod, Prisma } from '@prisma/client';

const ZERO = new Prisma.Decimal(0);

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

/** Expected cash in the drawer: gate fees on paid exits, plus cash pass payments, less their refunds. */
export function shiftCashBreakdown(gateCash: Prisma.Decimal | null, pass: ShiftPassCash | undefined): ShiftCashBreakdown {
  const gate = gateCash ?? ZERO;
  const passCash = pass?.passCash ?? ZERO;
  const passRefunds = pass?.passRefunds ?? ZERO;
  return { gateCash: gate, passCash, passRefunds, expectedCash: gate.plus(passCash).minus(passRefunds) };
}
