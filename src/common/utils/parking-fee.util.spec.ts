import { ParkingBillingBasis, ParkingRoundingMode } from '@prisma/client';

import { computeParkingFee, durationFee, type ParkingFeePlan } from './parking-fee.util';

const carId = 'car';
const pht = (local: string) => new Date(`${local}+08:00`);

const mallPlan = (): ParkingFeePlan => ({
  billingBasis: ParkingBillingBasis.PER_HOUR,
  increment: 1,
  amounts: [{ vehicleTypeId: carId, amount: 10 }],
  durationTiers: [{ incrementCount: 3, amounts: [{ vehicleTypeId: carId, amount: 50 }] }],
  windowStartMinute: null,
  windowEndMinute: null,
  overtimeAmounts: [],
});

const overnightPlan = (): ParkingFeePlan => ({
  billingBasis: ParkingBillingBasis.PER_HOUR,
  increment: 1,
  amounts: [{ vehicleTypeId: carId, amount: 150 }],
  durationTiers: [{ incrementCount: 12, amounts: [{ vehicleTypeId: carId, amount: 150 }] }],
  windowStartMinute: 18 * 60,
  windowEndMinute: 6 * 60,
  overtimeAmounts: [{ vehicleTypeId: carId, amount: 20 }],
});

const ceil = { graceMinutes: 0, roundingMode: ParkingRoundingMode.CEIL };

describe('durationFee — mall first-3-hours-flat then succeeding', () => {
  it('charges the opening band once for any stay inside it', () => {
    expect(durationFee(60, mallPlan(), carId, ParkingRoundingMode.CEIL)).toBe(50);
    expect(durationFee(180, mallPlan(), carId, ParkingRoundingMode.CEIL)).toBe(50);
  });

  it('adds ₱10 per succeeding hour after the opening band', () => {
    expect(durationFee(181, mallPlan(), carId, ParkingRoundingMode.CEIL)).toBe(60);
    expect(durationFee(5 * 60, mallPlan(), carId, ParkingRoundingMode.CEIL)).toBe(70);
  });
});

describe('computeParkingFee — PH examples', () => {
  it('mall: first 3 hours ₱50, then ₱10/hour (grace still free)', () => {
    const plan = mallPlan();
    expect(
      computeParkingFee({
        entryAt: pht('2026-09-06T10:00:00'),
        exitAt: pht('2026-09-06T12:00:00'),
        vehicleTypeId: carId,
        plan,
        rules: ceil,
      }),
    ).toBe(50);
    expect(
      computeParkingFee({
        entryAt: pht('2026-09-06T10:00:00'),
        exitAt: pht('2026-09-06T15:00:00'),
        vehicleTypeId: carId,
        plan,
        rules: ceil,
      }),
    ).toBe(70);
    expect(
      computeParkingFee({
        entryAt: pht('2026-09-06T10:00:00'),
        exitAt: pht('2026-09-06T10:10:00'),
        vehicleTypeId: carId,
        plan,
        rules: { graceMinutes: 15, roundingMode: ParkingRoundingMode.CEIL },
      }),
    ).toBe(0);
  });

  it('overnight 18:00–06:00: in-window flat band, overtime ₱/hour after 06:00', () => {
    const fee = computeParkingFee({
      entryAt: pht('2026-09-06T19:00:00'),
      exitAt: pht('2026-09-07T08:00:00'),
      vehicleTypeId: carId,
      plan: overnightPlan(),
      rules: ceil,
    });
    // 19:00–06:00 = 11h inside 12h flat band → ₱150; 06:00–08:00 = 2h overtime × ₱20
    expect(fee).toBe(150 + 40);
  });
});
