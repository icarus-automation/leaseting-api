import { ParkingBillingPeriod } from '@prisma/client';

import { DEFAULT_VEHICLE_TYPE_NAMES } from '../vehicle-types/vehicle-type.defaults';

type DefaultVehicleTypeName = (typeof DEFAULT_VEHICLE_TYPE_NAMES)[number];

/**
 * Starter parking rate board every new organization gets. Amounts are pesos,
 * one per default vehicle type. Orgs rename, reprice, archive, and add their
 * own from Settings → Rate plans.
 *
 * Figures are a plausible Metro Manila building board (round posted rates),
 * not a claim about any real property.
 */
export const DEFAULT_RATE_PLANS: {
  name: string;
  billingPeriod: ParkingBillingPeriod;
  amounts: Record<DefaultVehicleTypeName, number>;
}[] = [
  {
    name: 'Hourly',
    billingPeriod: ParkingBillingPeriod.HOURLY,
    amounts: { Car: 50, Motorcycle: 30, Truck: 80 },
  },
  {
    name: 'Daily',
    billingPeriod: ParkingBillingPeriod.DAILY,
    amounts: { Car: 400, Motorcycle: 250, Truck: 600 },
  },
  {
    name: 'Weekly',
    billingPeriod: ParkingBillingPeriod.WEEKLY,
    amounts: { Car: 2000, Motorcycle: 1200, Truck: 3000 },
  },
  {
    name: 'Monthly',
    billingPeriod: ParkingBillingPeriod.MONTHLY,
    amounts: { Car: 6000, Motorcycle: 3500, Truck: 9000 },
  },
];
