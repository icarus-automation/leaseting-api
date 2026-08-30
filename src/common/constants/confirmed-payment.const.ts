/**
 * Confirmed money: a Payment row that still counts toward balances, reports,
 * risk, SOAs, and every other aggregate. Voided rows stay in the table for
 * the audit trail and must be excluded from every sum.
 */
export const CONFIRMED_PAYMENT_WHERE = { voidedAt: null } as const;

export const CONFIRMED_PAYMENT_AMOUNT_SELECT = {
  where: CONFIRMED_PAYMENT_WHERE,
  select: { amount: true },
} as const;
