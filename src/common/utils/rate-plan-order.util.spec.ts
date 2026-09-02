import { ParkingBillingPeriod } from '@prisma/client';

import { sortRatePlans } from './rate-plan-order.util';

const plan = (
  name: string,
  billingPeriod: ParkingBillingPeriod,
  isArchived = false,
) => ({ name, billingPeriod, isArchived });

describe('sortRatePlans', () => {
  it('orders live plans by stay length, then name', () => {
    const sorted = sortRatePlans([
      plan('Weekend', ParkingBillingPeriod.WEEKLY),
      plan('Daily', ParkingBillingPeriod.DAILY),
      plan('Overnight', ParkingBillingPeriod.HOURLY),
      plan('Hourly', ParkingBillingPeriod.HOURLY),
      plan('Monthly', ParkingBillingPeriod.MONTHLY),
    ]);

    expect(sorted.map((row) => row.name)).toEqual([
      'Hourly',
      'Overnight',
      'Daily',
      'Weekend',
      'Monthly',
    ]);
  });

  it('pins archived plans after live ones', () => {
    const sorted = sortRatePlans([
      plan('Daily', ParkingBillingPeriod.DAILY, true),
      plan('Hourly', ParkingBillingPeriod.HOURLY),
    ]);

    expect(sorted.map((row) => row.name)).toEqual(['Hourly', 'Daily']);
  });
});
