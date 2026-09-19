import { ParkingBillingBasis } from '@prisma/client';

import { DEFAULT_VEHICLE_TYPE_NAMES } from '../vehicle-types/vehicle-type.defaults';

type DefaultVehicleTypeName = (typeof DEFAULT_VEHICLE_TYPE_NAMES)[number];

export const DEFAULT_RATE_PLANS: {
  name: string;
  billingBasis: ParkingBillingBasis;
  increment: number;
  amounts: Record<DefaultVehicleTypeName, number>;
}[] = [
  {
    name: 'Hourly',
    billingBasis: ParkingBillingBasis.PER_HOUR,
    increment: 1,
    amounts: { Car: 50, Motorcycle: 30, Truck: 80 },
  },
  {
    name: 'Daily',
    billingBasis: ParkingBillingBasis.PER_DAY,
    increment: 1,
    amounts: { Car: 400, Motorcycle: 250, Truck: 600 },
  },
  {
    name: 'Weekly',
    billingBasis: ParkingBillingBasis.PER_DAY,
    increment: 7,
    amounts: { Car: 2000, Motorcycle: 1200, Truck: 3000 },
  },
  {
    name: 'Monthly',
    billingBasis: ParkingBillingBasis.PER_DAY,
    increment: 30,
    amounts: { Car: 6000, Motorcycle: 3500, Truck: 9000 },
  },
];
