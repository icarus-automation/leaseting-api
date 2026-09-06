import { ParkingBillingBasis } from '@prisma/client';

import { ratePlanIncrementMinutes } from './rate-plan-increment.util';

describe('ratePlanIncrementMinutes', () => {
  it('maps the former Hourly / Daily / Weekly / Monthly board onto minutes', () => {
    expect(ratePlanIncrementMinutes(ParkingBillingBasis.PER_HOUR, 1)).toBe(60);
    expect(ratePlanIncrementMinutes(ParkingBillingBasis.PER_DAY, 1)).toBe(1440);
    expect(ratePlanIncrementMinutes(ParkingBillingBasis.PER_DAY, 7)).toBe(10080);
    expect(ratePlanIncrementMinutes(ParkingBillingBasis.PER_DAY, 30)).toBe(43200);
  });

  it('supports sub-hour slices', () => {
    expect(ratePlanIncrementMinutes(ParkingBillingBasis.PER_MINUTE, 15)).toBe(15);
  });
});
