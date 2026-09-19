import { ParkingBillingBasis } from '@prisma/client';

import { pickDefaultTransientRatePlan, sortRatePlans } from './rate-plan-order.util';

const plan = (
  name: string,
  billingBasis: ParkingBillingBasis,
  increment: number,
  isArchived = false,
) => ({ id: name, name, billingBasis, increment, isArchived });

describe('sortRatePlans', () => {
  it('orders live plans by slice length, then name', () => {
    const sorted = sortRatePlans([
      plan('Weekend', ParkingBillingBasis.PER_DAY, 7),
      plan('Daily', ParkingBillingBasis.PER_DAY, 1),
      plan('Overnight', ParkingBillingBasis.PER_HOUR, 8),
      plan('Hourly', ParkingBillingBasis.PER_HOUR, 1),
      plan('Monthly', ParkingBillingBasis.PER_DAY, 30),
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
      plan('Daily', ParkingBillingBasis.PER_DAY, 1, true),
      plan('Hourly', ParkingBillingBasis.PER_HOUR, 1),
    ]);

    expect(sorted.map((row) => row.name)).toEqual(['Hourly', 'Daily']);
  });
});

describe('pickDefaultTransientRatePlan', () => {
  it('picks the shortest live slice so weekly/monthly are not the gate default', () => {
    const picked = pickDefaultTransientRatePlan([
      plan('Monthly', ParkingBillingBasis.PER_DAY, 30),
      plan('Hourly', ParkingBillingBasis.PER_HOUR, 1),
      plan('Daily', ParkingBillingBasis.PER_DAY, 1),
    ]);

    expect(picked?.name).toBe('Hourly');
  });

  it('skips archived plans', () => {
    const picked = pickDefaultTransientRatePlan([
      plan('Hourly', ParkingBillingBasis.PER_HOUR, 1, true),
      plan('Daily', ParkingBillingBasis.PER_DAY, 1),
    ]);

    expect(picked?.name).toBe('Daily');
  });
});
