import { ParkingBillingBasis, ParkingRoundingMode } from '@prisma/client';

import type { ParkingFeeRules } from './parking-fee.util';
import { QuotablePlan, chooseRate, quoteEveryPlan } from './parking-rate-quotes.util';

const CAR = 'car';
const MOTORCYCLE = 'motorcycle';
const ENTRY_AT = new Date('2026-09-07T02:00:00+08:00');
const HOUR_MS = 60 * 60_000;
const afterHours = (hours: number) => new Date(ENTRY_AT.getTime() + hours * HOUR_MS);
const ceil: ParkingFeeRules = { graceMinutes: 0, roundingMode: ParkingRoundingMode.CEIL };

function plan(
  id: string,
  billingBasis: ParkingBillingBasis,
  increment: number,
  carAmount: number,
  overrides: Partial<QuotablePlan> = {},
): QuotablePlan {
  return {
    id,
    name: id,
    billingBasis,
    increment,
    amounts: [{ vehicleTypeId: CAR, amount: carAmount }],
    durationTiers: [],
    windowStartMinute: null,
    windowEndMinute: null,
    overtimeAmounts: [],
    ...overrides,
  };
}

/** The default board: Hourly 50, Daily 400, a plan billed every 7 days at 2,000. */
const board = (): QuotablePlan[] => [
  plan('Hourly', ParkingBillingBasis.PER_HOUR, 1, 50),
  plan('Daily', ParkingBillingBasis.PER_DAY, 1, 400),
  plan('Every 7 days', ParkingBillingBasis.PER_DAY, 7, 2000),
];

const quote = (exitAt: Date, plans: QuotablePlan[], rules = ceil, vehicleTypeId = CAR) =>
  quoteEveryPlan({ entryAt: ENTRY_AT, exitAt, vehicleTypeId, plans, rules });

const best = (exitAt: Date, plans: QuotablePlan[], rules = ceil) => chooseRate(quote(exitAt, plans, rules))?.best;

describe('best rate', () => {
  it('quotes Daily for a 70-hour stay, not the 3,500 Hourly fee and not the longest plan', () => {
    expect(quote(afterHours(70), board())).toEqual([
      { ratePlanId: 'Daily', ratePlanName: 'Daily', fee: 1200 },
      { ratePlanId: 'Every 7 days', ratePlanName: 'Every 7 days', fee: 2000 },
      { ratePlanId: 'Hourly', ratePlanName: 'Hourly', fee: 3500 },
    ]);
    expect(best(afterHours(70), board())).toMatchObject({ ratePlanName: 'Daily', fee: 1200 });
  });

  it('quotes Hourly for a 2-hour stay', () => {
    expect(best(afterHours(2), board())).toMatchObject({ ratePlanName: 'Hourly', fee: 100 });
  });

  it('moves to the 7-day plan once it is cheaper than days', () => {
    expect(best(afterHours(6 * 24), board())).toMatchObject({ ratePlanName: 'Every 7 days', fee: 2000 });
  });

  it('prices an organization with entirely different plans from their units and intervals alone', () => {
    const custom = [
      plan('Gabi-gabi', ParkingBillingBasis.PER_MINUTE, 30, 25),
      plan('Tatlong Araw', ParkingBillingBasis.PER_DAY, 3, 900),
      plan('Kalahating Araw', ParkingBillingBasis.PER_HOUR, 12, 350),
    ];

    expect(quote(afterHours(2), custom).map(({ ratePlanName, fee }) => [ratePlanName, fee])).toEqual([
      ['Gabi-gabi', 100],
      ['Kalahating Araw', 350],
      ['Tatlong Araw', 900],
    ]);
    expect(best(afterHours(30), custom)).toMatchObject({ ratePlanName: 'Tatlong Araw', fee: 900 });
    expect(best(afterHours(20), custom)).toMatchObject({ ratePlanName: 'Kalahating Araw', fee: 700 });
  });

  it('prices opening bands through the same engine', () => {
    const mall = plan('Mall', ParkingBillingBasis.PER_HOUR, 1, 20, {
      durationTiers: [{ incrementCount: 3, amounts: [{ vehicleTypeId: CAR, amount: 40 }] }],
    });

    expect(best(afterHours(2), [...board(), mall])).toMatchObject({ ratePlanName: 'Mall', fee: 40 });
  });

  it('never prices a long interval at zero under NEAREST rounding', () => {
    const nearest: ParkingFeeRules = { graceMinutes: 0, roundingMode: ParkingRoundingMode.NEAREST };

    expect(quote(afterHours(2), board(), nearest).map(({ ratePlanName, fee }) => [ratePlanName, fee])).toEqual([
      ['Hourly', 100],
      ['Daily', 400],
      ['Every 7 days', 2000],
    ]);
  });

  it('leaves out a plan with no price for the vehicle type', () => {
    const plans = [...board(), plan('Cars only', ParkingBillingBasis.PER_MINUTE, 1, 0.01)];

    expect(quote(afterHours(2), plans, ceil, MOTORCYCLE)).toEqual([]);
    expect(chooseRate(quote(afterHours(2), plans, ceil, MOTORCYCLE))).toBeNull();
  });

  it('leaves out a windowed plan that has no overtime price for time outside its window', () => {
    const overnight = plan('Overnight', ParkingBillingBasis.PER_HOUR, 1, 10, {
      windowStartMinute: 18 * 60,
      windowEndMinute: 6 * 60,
      overtimeAmounts: [{ vehicleTypeId: MOTORCYCLE, amount: 5 }],
    });

    // 02:00 to 04:00 in Manila sits inside the window; 02:00 to 08:00 runs two hours past it.
    expect(best(afterHours(2), [...board(), overnight])).toMatchObject({ ratePlanName: 'Overnight', fee: 20 });
    expect(quote(afterHours(6), [...board(), overnight]).map((row) => row.ratePlanName)).not.toContain('Overnight');
  });

  it('keeps the board order between equal fees', () => {
    const twin = plan('Also hourly', ParkingBillingBasis.PER_HOUR, 1, 50);

    expect(quote(afterHours(2), [board()[0], twin]).map((row) => row.ratePlanName)).toEqual(['Hourly', 'Also hourly']);
  });
});

describe('chooseRate', () => {
  const quotes = quote(afterHours(70), board());

  it('charges the best rate when no plan is picked', () => {
    expect(chooseRate(quotes)).toMatchObject({ chosen: { ratePlanName: 'Daily' }, overridden: false });
  });

  it('charges a picked plan and calls it an override when it costs more', () => {
    expect(chooseRate(quotes, 'Hourly')).toMatchObject({
      best: { ratePlanName: 'Daily', fee: 1200 },
      chosen: { ratePlanName: 'Hourly', fee: 3500 },
      overridden: true,
    });
  });

  it('does not call a picked plan tied with the best rate an override', () => {
    const tied = quote(afterHours(2), [board()[0], plan('Also hourly', ParkingBillingBasis.PER_HOUR, 1, 50)]);

    expect(chooseRate(tied, 'Also hourly')).toMatchObject({ chosen: { ratePlanName: 'Also hourly' }, overridden: false });
  });

  it('answers null for a picked plan that does not price the stay', () => {
    expect(chooseRate(quotes, 'Archived plan')).toBeNull();
  });
});
