import { ParkingBillingBasis } from '@prisma/client';

/**
 * Minutes in one increment unit. The terminal later bills
 * ceil/round(billableMinutes / (unit × increment)).
 */
export const BILLING_BASIS_MINUTES: Record<ParkingBillingBasis, number> = {
  PER_MINUTE: 1,
  PER_HOUR: 60,
  PER_DAY: 1440,
};

export function ratePlanIncrementMinutes(
  billingBasis: ParkingBillingBasis,
  increment: number,
): number {
  return BILLING_BASIS_MINUTES[billingBasis] * increment;
}
