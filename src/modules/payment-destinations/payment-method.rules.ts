import { BadRequestException } from '@nestjs/common';
import { PaymentDestinationType, PaymentMethod } from '@prisma/client';

export const PAYMENT_METHOD_ERRORS = {
  onlineNeedsDestination: 'An online payment needs the destination the money went to.',
  destinationOnlyOnline: 'Only an online payment names a destination. Remove the destination or choose Online.',
  checkDetailsOnlyCheck: 'Check number, bank, and date go only with a check payment.',
  destinationUnavailable: "That destination is not enabled for this property. Pick one from the property's list.",
} as const;

export const DESTINATION_FIELD_ERRORS = {
  accountRequired: 'A bank or e-wallet destination needs an account name and account number.',
  cryptoRequired: 'A crypto destination needs a network and a wallet address.',
} as const;

/**
 * How money can be received. DEPOSIT is left out: only a deposit application makes
 * that payment, from funds the lease already holds.
 */
export const COLLECTED_PAYMENT_METHODS = [PaymentMethod.CASH, PaymentMethod.CHECK, PaymentMethod.ONLINE] as const;

export const COLLECTED_PAYMENT_METHOD_MESSAGE = 'method must be CASH, CHECK, or ONLINE';

/** What a staff member entered for how a payment was received. */
export interface PaymentMethodInput {
  method: PaymentMethod;
  destinationId?: string | null;
  checkNumber?: string | null;
  checkBank?: string | null;
  checkDate?: string | null;
}

export interface CheckDetails {
  checkNumber: string | null;
  checkBank: string | null;
  checkDate: Date | null;
}

const NO_CHECK_DETAILS: CheckDetails = { checkNumber: null, checkBank: null, checkDate: null };

function trimmedOrNull(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

/**
 * Refuses a method whose destination or check details do not belong to it: ONLINE
 * needs a destination, CASH and CHECK take none, and only CHECK carries check details.
 * Whether the destination is usable at the bill's property is the caller's check.
 */
export function assertPaymentMethodShape(input: PaymentMethodInput): void {
  const hasDestination = Boolean(input.destinationId);
  if (input.method === PaymentMethod.ONLINE && !hasDestination) {
    throw new BadRequestException(PAYMENT_METHOD_ERRORS.onlineNeedsDestination);
  }
  if (input.method !== PaymentMethod.ONLINE && hasDestination) {
    throw new BadRequestException(PAYMENT_METHOD_ERRORS.destinationOnlyOnline);
  }
  const hasCheckDetails = [input.checkNumber, input.checkBank, input.checkDate].some((value) => trimmedOrNull(value));
  if (input.method !== PaymentMethod.CHECK && hasCheckDetails) {
    throw new BadRequestException(PAYMENT_METHOD_ERRORS.checkDetailsOnlyCheck);
  }
}

/** The check details to store: trimmed, blank as null, and none at all unless the method is CHECK. */
export function checkDetailsOf(input: PaymentMethodInput): CheckDetails {
  if (input.method !== PaymentMethod.CHECK) return NO_CHECK_DETAILS;
  const checkDate = trimmedOrNull(input.checkDate);
  return {
    checkNumber: trimmedOrNull(input.checkNumber),
    checkBank: trimmedOrNull(input.checkBank),
    checkDate: checkDate ? new Date(checkDate) : null,
  };
}

/**
 * A pass sale from a terminal build that predates the method field sends only an
 * optional destination: none was cash, one was money sent to that account.
 */
export function inferPassPaymentMethod(method: PaymentMethod | undefined, destinationId: string | undefined): PaymentMethod {
  if (method) return method;
  return destinationId ? PaymentMethod.ONLINE : PaymentMethod.CASH;
}

/** A destination's account fields, as entered or as they stand after an edit. */
export interface DestinationFields {
  type: PaymentDestinationType;
  accountName?: string | null;
  accountNumber?: string | null;
  network?: string | null;
  walletAddress?: string | null;
}

export interface StoredDestinationFields {
  accountName: string | null;
  accountNumber: string | null;
  network: string | null;
  walletAddress: string | null;
}

/**
 * The account fields a destination of this type stores. Bank and e-wallet keep an
 * account name and number, crypto a network and wallet address; the other pair is
 * cleared so a type change leaves nothing stale behind.
 */
export function destinationFieldsFor(fields: DestinationFields): StoredDestinationFields {
  if (fields.type === PaymentDestinationType.CRYPTO) {
    const network = trimmedOrNull(fields.network);
    const walletAddress = trimmedOrNull(fields.walletAddress);
    if (!network || !walletAddress) throw new BadRequestException(DESTINATION_FIELD_ERRORS.cryptoRequired);
    return { accountName: null, accountNumber: null, network, walletAddress };
  }
  const accountName = trimmedOrNull(fields.accountName);
  const accountNumber = trimmedOrNull(fields.accountNumber);
  if (!accountName || !accountNumber) throw new BadRequestException(DESTINATION_FIELD_ERRORS.accountRequired);
  return { accountName, accountNumber, network: null, walletAddress: null };
}
