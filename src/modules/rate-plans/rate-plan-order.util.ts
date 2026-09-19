import { ParkingBillingBasis } from '@prisma/client';

import { ratePlanIncrementMinutes } from './rate-plan-increment.util';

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
