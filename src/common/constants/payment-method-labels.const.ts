import { PaymentMethod } from '@prisma/client';

/** Human labels for payment methods, shared by reports and receipts. */
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  [PaymentMethod.CASH]: 'Cash',
  [PaymentMethod.BANK_TRANSFER]: 'Bank Transfer',
  [PaymentMethod.GCASH]: 'GCash',
  [PaymentMethod.CHECK]: 'Check',
  [PaymentMethod.OTHER]: 'Other',
};
