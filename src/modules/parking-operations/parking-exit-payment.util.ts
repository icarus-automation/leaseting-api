import { BadRequestException } from '@nestjs/common';
import { PaymentMethod, Prisma } from '@prisma/client';

/** How an exit fee may be paid: cash into the drawer, or online to a payment destination. */
export const EXIT_PAYMENT_METHODS = [PaymentMethod.CASH, PaymentMethod.ONLINE] as const;

export type ExitPaymentMethod = (typeof EXIT_PAYMENT_METHODS)[number];

export const EXIT_PAYMENT_METHOD_MESSAGE = 'method must be CASH or ONLINE';

const REFERENCE_LAST4_PATTERN = /^[A-Z0-9]{4}$/;

/** Spaces and dashes a payer may copy along with a reference number. */
const REFERENCE_SEPARATORS = /[\s-]+/g;

export const EXIT_PAYMENT_ERRORS = {
  cashTakesNoDetails: 'A cash exit takes no destination or reference. Choose a non-cash payment, or clear them.',
  destinationRequired: 'Pick the payment destination the payer sent the money to.',
  last4Required: "Enter the last 4 digits of the payer's reference number.",
  last4Shape: "Enter exactly 4 letters or digits from the end of the payer's reference number.",
  referenceMismatch: 'The full reference number does not end in the last 4 entered. Check both and try again.',
  nothingToCollect: 'There is nothing to collect on this stay. Record the exit as cash.',
} as const;

/** What the attendant entered for how the exit was paid. */
export interface ExitPaymentInput {
  method?: ExitPaymentMethod;
  destinationId?: string;
  referenceLast4?: string;
  reference?: string;
}

/** The payment details to store, checked except for the destination being usable here. */
export interface ExitPayment {
  method: ExitPaymentMethod;
  destinationId: string | null;
  referenceLast4: string | null;
  reference: string | null;
}

const trimmedOrNull = (value: string | undefined): string | null => value?.trim() || null;

/**
 * Cash names no destination and no reference. A non-cash payment names its destination and
 * the last 4 characters of the payer's reference, stored in capitals; the full reference is
 * optional and, when given, must end in those 4. A build that sends no method pays cash.
 */
export function resolveExitPayment(input: ExitPaymentInput): ExitPayment {
  const method = input.method ?? PaymentMethod.CASH;
  const destinationId = trimmedOrNull(input.destinationId);
  const last4 = trimmedOrNull(input.referenceLast4)?.toUpperCase() ?? null;
  const reference = trimmedOrNull(input.reference);

  if (method === PaymentMethod.CASH) {
    if (destinationId || last4 || reference) throw new BadRequestException(EXIT_PAYMENT_ERRORS.cashTakesNoDetails);
    return { method, destinationId: null, referenceLast4: null, reference: null };
  }

  if (!destinationId) throw new BadRequestException(EXIT_PAYMENT_ERRORS.destinationRequired);
  if (!last4) throw new BadRequestException(EXIT_PAYMENT_ERRORS.last4Required);
  if (!REFERENCE_LAST4_PATTERN.test(last4)) throw new BadRequestException(EXIT_PAYMENT_ERRORS.last4Shape);
  if (reference && !reference.replace(REFERENCE_SEPARATORS, '').toUpperCase().endsWith(last4)) {
    throw new BadRequestException(EXIT_PAYMENT_ERRORS.referenceMismatch);
  }
  return { method, destinationId, referenceLast4: last4, reference };
}

/**
 * The change owed for what was tendered against the fee the API priced at this moment. Cash
 * may be more than the fee. A non-cash payment is recorded at exactly the fee, since its
 * change could only come out of the drawer; a fee that rose while the payer was sending is
 * a mismatch to quote again, never a short payment to record.
 */
export function changeFor(
  method: ExitPaymentMethod,
  fee: Prisma.Decimal,
  tendered: Prisma.Decimal,
): Prisma.Decimal {
  const feeLabel = fee.toFixed(2);
  if (method === PaymentMethod.CASH) {
    if (tendered.lessThan(fee)) throw new BadRequestException(`Cash tendered is less than the ${feeLabel} fee`);
    return tendered.minus(fee);
  }
  if (fee.isZero()) throw new BadRequestException(EXIT_PAYMENT_ERRORS.nothingToCollect);
  if (!tendered.equals(fee)) {
    throw new BadRequestException(
      `The fee is now ${feeLabel}, not the ${tendered.toFixed(2)} entered. Check the amount received and try again.`,
    );
  }
  return new Prisma.Decimal(0);
}
