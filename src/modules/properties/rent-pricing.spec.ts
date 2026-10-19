import { BadRequestException } from '@nestjs/common';
import { BillType, PricingBasis, Prisma } from '@prisma/client';

import {
  acceptUnitPricing,
  assertLeaseRentEditable,
  priceOnboardingCharges,
  snapshotLeaseRent,
  toLeaseRentWire,
  viewUnitRent,
  type UnitPricingInput,
} from './rent-pricing';

const dec = (value: number | string): Prisma.Decimal => new Prisma.Decimal(value);

const AREA_ONLY = 'A per-sqm unit needs a floor area.';
const RATE_ONLY = 'A per-sqm unit needs a rate per sqm. Set the unit override or the property default.';
const BOTH_MISSING = `${AREA_ONLY} ${RATE_ONLY}`;

function perSqm(overrides: Partial<UnitPricingInput> = {}): UnitPricingInput {
  return {
    pricingBasis: PricingBasis.PER_SQM,
    floorAreaSqm: dec('45.5'),
    ratePerSqmOverride: null,
    defaultRatePerSqm: dec(650),
    ...overrides,
  };
}

function fixed(overrides: Partial<UnitPricingInput> = {}): UnitPricingInput {
  return {
    pricingBasis: PricingBasis.FIXED,
    floorAreaSqm: null,
    ratePerSqmOverride: null,
    defaultRatePerSqm: null,
    ...overrides,
  };
}

function messageOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).message;
  }
  throw new Error('expected a BadRequestException');
}

describe('rent pricing', () => {
  it('prices 45.5 sqm at 650 as 29575 whole pesos', () => {
    const unit = perSqm();

    expect(viewUnitRent(unit).computedMonthlyRent).toBe(29575);
    expect(viewUnitRent(unit).effectiveRatePerSqm).toBe(650);
    expect(viewUnitRent(unit).floorAreaSqm).toBe(45.5);

    const snapshot = snapshotLeaseRent(unit, dec('1.50'));
    expect(snapshot.rentPricingBasis).toBe(PricingBasis.PER_SQM);
    expect(snapshot.monthlyRent.equals(dec(29575))).toBe(true);
    if (snapshot.rentPricingBasis === PricingBasis.PER_SQM) {
      expect(snapshot.rentFloorAreaSqm.equals(dec('45.5'))).toBe(true);
      expect(snapshot.rentRatePerSqm.equals(dec(650))).toBe(true);
    }
  });

  it('rounds a half peso half-up to the next whole peso', () => {
    const unit = perSqm({
      floorAreaSqm: dec('10.25'),
      ratePerSqmOverride: dec(10),
      defaultRatePerSqm: dec(999),
    });

    const snapshot = snapshotLeaseRent(unit, dec(1));
    expect(snapshot.monthlyRent.equals(dec(103))).toBe(true);
    expect(viewUnitRent(unit).computedMonthlyRent).toBe(103);
  });

  it('lets a unit override beat the property default, including zero', () => {
    const overridden = perSqm({
      floorAreaSqm: dec(30),
      ratePerSqmOverride: dec(150),
      defaultRatePerSqm: dec(200),
    });
    expect(viewUnitRent(overridden)).toMatchObject({
      effectiveRatePerSqm: 150,
      computedMonthlyRent: 4500,
      ratePerSqmOverride: 150,
    });
    expect(snapshotLeaseRent(overridden, dec(1)).monthlyRent.equals(dec(4500))).toBe(true);

    const zero = perSqm({
      floorAreaSqm: dec(25),
      ratePerSqmOverride: dec(0),
      defaultRatePerSqm: dec(650),
    });
    expect(viewUnitRent(zero)).toMatchObject({ effectiveRatePerSqm: 0, computedMonthlyRent: 0 });
  });

  it('returns a null computed rent and rejects a lease when the per-sqm rate is cleared', () => {
    const unit = perSqm({ ratePerSqmOverride: null, defaultRatePerSqm: null });

    expect(viewUnitRent(unit).computedMonthlyRent).toBeNull();
    expect(viewUnitRent(unit).effectiveRatePerSqm).toBeNull();
    expect(messageOf(() => snapshotLeaseRent(unit, dec(5000)))).toBe(RATE_ONLY);
    expect(messageOf(() => acceptUnitPricing(unit))).toBe(RATE_ONLY);
  });

  it('keeps a fixed offered amount, including centavos, and a null breakdown', () => {
    const offered = dec('4800.55');
    const snapshot = snapshotLeaseRent(fixed({ floorAreaSqm: dec('22.5'), defaultRatePerSqm: dec(200) }), offered);

    expect(snapshot).toEqual({
      rentPricingBasis: PricingBasis.FIXED,
      monthlyRent: offered,
      rentFloorAreaSqm: null,
      rentRatePerSqm: null,
    });
    expect(viewUnitRent(fixed({ floorAreaSqm: dec('22.5'), ratePerSqmOverride: dec(150) })).computedMonthlyRent).toBeNull();
  });

  it('names the missing area, the missing rate, or both in one 400', () => {
    const missingArea = perSqm({ floorAreaSqm: null, ratePerSqmOverride: dec(650), defaultRatePerSqm: null });
    const missingRate = perSqm({ floorAreaSqm: dec(25), ratePerSqmOverride: null, defaultRatePerSqm: null });
    const missingBoth = perSqm({ floorAreaSqm: null, ratePerSqmOverride: null, defaultRatePerSqm: null });
    const zeroArea = perSqm({ floorAreaSqm: dec(0), ratePerSqmOverride: dec(650), defaultRatePerSqm: null });

    for (const run of [
      () => acceptUnitPricing(missingArea),
      () => snapshotLeaseRent(missingArea, dec(1)),
      () => priceOnboardingCharges(missingArea, [{ billType: BillType.RENT, amount: 1 }]),
    ]) {
      expect(messageOf(run)).toBe(AREA_ONLY);
    }

    for (const run of [
      () => acceptUnitPricing(missingRate),
      () => snapshotLeaseRent(missingRate, dec(1)),
      () => priceOnboardingCharges(missingRate, [{ billType: BillType.RENT, amount: 1 }]),
    ]) {
      expect(messageOf(run)).toBe(RATE_ONLY);
    }

    for (const run of [
      () => acceptUnitPricing(missingBoth),
      () => snapshotLeaseRent(missingBoth, dec(1)),
      () => priceOnboardingCharges(missingBoth, [{ billType: BillType.RENT, amount: 1 }]),
    ]) {
      expect(messageOf(run)).toBe(BOTH_MISSING);
    }

    expect(messageOf(() => acceptUnitPricing(zeroArea))).toBe(AREA_ONLY);
  });

  it('rejects a non-positive area or a negative override on a fixed unit', () => {
    expect(messageOf(() => acceptUnitPricing(fixed({ floorAreaSqm: dec(0) })))).toBe(
      'Floor area must be greater than zero.',
    );
    expect(messageOf(() => acceptUnitPricing(fixed({ ratePerSqmOverride: dec(-1) })))).toBe(
      'Rate per sqm cannot be negative.',
    );
    expect(acceptUnitPricing(fixed({ floorAreaSqm: dec('22.5') }))).toEqual({
      pricingBasis: PricingBasis.FIXED,
      floorAreaSqm: dec('22.5'),
      ratePerSqmOverride: null,
    });
  });

  it('replaces only the rent line and sums the other charges', () => {
    const priced = priceOnboardingCharges(perSqm({ floorAreaSqm: dec(25), defaultRatePerSqm: dec(200) }), [
      { name: 'Monthly Rent', billType: BillType.RENT, amount: 1, chargeItemId: 'rent-item' },
      { name: 'Parking', billType: BillType.OTHER, description: 'Slot B2', amount: 1500 },
    ]);

    expect(priced.charges).toEqual([
      { name: 'Monthly Rent', billType: BillType.RENT, amount: 5000, chargeItemId: 'rent-item' },
      { name: 'Parking', billType: BillType.OTHER, description: 'Slot B2', amount: 1500 },
    ]);
    expect(priced.snapshot.monthlyRent.equals(dec(6500))).toBe(true);
    expect(priced.snapshot.rentPricingBasis).toBe(PricingBasis.PER_SQM);
  });

  it('rejects zero or two rent lines on a per-sqm unit', () => {
    const unit = perSqm();
    expect(
      messageOf(() =>
        priceOnboardingCharges(unit, [
          { billType: BillType.OTHER, amount: 100 },
          { billType: BillType.OTHER, amount: 50 },
        ]),
      ),
    ).toBe('A per-sqm unit has one rent charge.');
    expect(
      messageOf(() =>
        priceOnboardingCharges(unit, [
          { billType: BillType.RENT, amount: 1 },
          { billType: BillType.RENT, amount: 2 },
        ]),
      ),
    ).toBe('A per-sqm unit has one rent charge.');
  });

  it('keeps fixed onboarding charges and sums them', () => {
    const priced = priceOnboardingCharges(fixed(), [
      { name: 'Monthly Rent', billType: BillType.RENT, amount: 6500 },
      { name: 'Parking', billType: BillType.OTHER, amount: 1500 },
    ]);

    expect(priced.charges).toEqual([
      { name: 'Monthly Rent', billType: BillType.RENT, amount: 6500 },
      { name: 'Parking', billType: BillType.OTHER, amount: 1500 },
    ]);
    expect(priced.snapshot).toMatchObject({
      rentPricingBasis: PricingBasis.FIXED,
      rentFloorAreaSqm: null,
      rentRatePerSqm: null,
    });
    expect(priced.snapshot.monthlyRent.equals(dec(8000))).toBe(true);
  });

  it('rejects a monthly rent patch on a per-sqm lease and allows it on a fixed lease', () => {
    expect(
      messageOf(() => assertLeaseRentEditable({ rentPricingBasis: PricingBasis.PER_SQM }, { monthlyRent: 100 })),
    ).toBe('Per-sqm rent is fixed at signing. Create a new lease to change it.');
    expect(() => assertLeaseRentEditable({ rentPricingBasis: PricingBasis.PER_SQM }, {})).not.toThrow();
    expect(() => assertLeaseRentEditable({ rentPricingBasis: PricingBasis.FIXED }, { monthlyRent: 100 })).not.toThrow();
  });

  it('maps snapshot decimals to JSON numbers without recomputing', () => {
    expect(
      toLeaseRentWire({
        rentPricingBasis: PricingBasis.PER_SQM,
        rentFloorAreaSqm: dec('45.5'),
        rentRatePerSqm: dec(650),
      }),
    ).toEqual({
      rentPricingBasis: PricingBasis.PER_SQM,
      rentFloorAreaSqm: 45.5,
      rentRatePerSqm: 650,
    });
    expect(
      toLeaseRentWire({
        rentPricingBasis: PricingBasis.FIXED,
        rentFloorAreaSqm: null,
        rentRatePerSqm: null,
      }),
    ).toEqual({
      rentPricingBasis: PricingBasis.FIXED,
      rentFloorAreaSqm: null,
      rentRatePerSqm: null,
    });
  });
});
