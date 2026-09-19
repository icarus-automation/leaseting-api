export const CONFIRMED_PAYMENT_WHERE = { voidedAt: null } as const;

export const CONFIRMED_PAYMENT_AMOUNT_SELECT = {
  where: CONFIRMED_PAYMENT_WHERE,
  select: { amount: true },
} as const;
