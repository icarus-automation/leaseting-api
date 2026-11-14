export const CONFIRMED_PAYMENT_WHERE = { voidedAt: null } as const;

export const CONFIRMED_PAYMENT_AMOUNT_SELECT = {
  where: CONFIRMED_PAYMENT_WHERE,
  select: { amount: true },
} as const;

/** Amount plus the payment date, for a list that shows when a bill was settled. */
export const CONFIRMED_PAYMENT_SETTLEMENT_SELECT = {
  where: CONFIRMED_PAYMENT_WHERE,
  select: { amount: true, paidOn: true },
} as const;
