import { PaymentDestinationType, PaymentMethod } from '@prisma/client';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  [PaymentMethod.CASH]: 'Cash',
  [PaymentMethod.CHECK]: 'Check',
  [PaymentMethod.ONLINE]: 'Online',
};

export const PAYMENT_DESTINATION_TYPE_LABELS: Record<PaymentDestinationType, string> = {
  [PaymentDestinationType.BANK_TRANSFER]: 'Bank transfer',
  [PaymentDestinationType.E_WALLET]: 'E-wallet',
  [PaymentDestinationType.CRYPTO]: 'Crypto',
};
