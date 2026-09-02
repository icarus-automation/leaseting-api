import { ParkingBillingPeriod } from '@prisma/client';

/**
 * Display order for parking rate plans: live rows first, then by how a stay
 * lengthens (hourly → daily → weekly → monthly), then name. Alphabetical
 * order would put Daily before Hourly, which is the kind of small wrongness
 * that makes a rate board feel unconsidered.
 */
const BILLING_PERIOD_ORDER: Record<ParkingBillingPeriod, number> = {
  HOURLY: 0,
  DAILY: 1,
  WEEKLY: 2,
  MONTHLY: 3,
};

export function sortRatePlans<
  T extends { name: string; billingPeriod: ParkingBillingPeriod; isArchived: boolean },
>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      Number(a.isArchived) - Number(b.isArchived) ||
      BILLING_PERIOD_ORDER[a.billingPeriod] - BILLING_PERIOD_ORDER[b.billingPeriod] ||
      a.name.localeCompare(b.name),
  );
}
