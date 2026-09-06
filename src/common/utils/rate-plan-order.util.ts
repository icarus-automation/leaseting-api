import { ParkingBillingBasis } from '@prisma/client';

import { ratePlanIncrementMinutes } from './rate-plan-increment.util';

/**
 * Display order for parking rate plans: live rows first, then by how long one
 * billed slice is (15 minutes before hourly before daily before weekly-style
 * 7-day), then name. Alphabetical order would put Daily before Hourly.
 */
export function sortRatePlans<
  T extends {
    name: string;
    billingBasis: ParkingBillingBasis;
    increment: number;
    isArchived: boolean;
  },
>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      Number(a.isArchived) - Number(b.isArchived) ||
      ratePlanIncrementMinutes(a.billingBasis, a.increment) -
        ratePlanIncrementMinutes(b.billingBasis, b.increment) ||
      a.name.localeCompare(b.name),
  );
}

/** Shortest live slice — the usual gate default (hourly / per-increment). */
export function pickDefaultTransientRatePlan<
  T extends {
    id: string;
    name: string;
    billingBasis: ParkingBillingBasis;
    increment: number;
    isArchived: boolean;
  },
>(plans: T[]): T | null {
  return sortRatePlans(plans.filter((plan) => !plan.isArchived))[0] ?? null;
}
