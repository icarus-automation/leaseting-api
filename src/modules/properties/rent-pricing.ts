import { BadRequestException } from '@nestjs/common';
import { BillType, PricingBasis, Prisma } from '@prisma/client';

const AREA_REQUIRED = 'A per-sqm unit needs a floor area.';
const RATE_REQUIRED = 'A per-sqm unit needs a rate per sqm. Set the unit override or the property default.';
const NEGATIVE_RATE = 'Rate per sqm cannot be negative.';
const AREA_POSITIVE = 'Floor area must be greater than zero.';

export interface UnitPricingInput {
  pricingBasis: PricingBasis;
  floorAreaSqm: Prisma.Decimal | null;
  ratePerSqmOverride: Prisma.Decimal | null;
  defaultRatePerSqm: Prisma.Decimal | null;
}

export interface UnitPricingColumns {
  pricingBasis: PricingBasis;
  floorAreaSqm: Prisma.Decimal | null;
  ratePerSqmOverride: Prisma.Decimal | null;
}

export interface UnitRentView {
  pricingBasis: PricingBasis;
  floorAreaSqm: number | null;
  ratePerSqmOverride: number | null;
  effectiveRatePerSqm: number | null;
  computedMonthlyRent: number | null;
}

export type LeaseRentSnapshot =
  | {
      rentPricingBasis: typeof PricingBasis.FIXED;
      monthlyRent: Prisma.Decimal;
      rentFloorAreaSqm: null;
      rentRatePerSqm: null;
    }
  | {
      rentPricingBasis: typeof PricingBasis.PER_SQM;
      monthlyRent: Prisma.Decimal;
      rentFloorAreaSqm: Prisma.Decimal;
      rentRatePerSqm: Prisma.Decimal;
    };

export interface LeaseRentWire {
  rentPricingBasis: PricingBasis;
  rentFloorAreaSqm: number | null;
  rentRatePerSqm: number | null;
}

export interface PricedOnboardingRent<T extends { billType: BillType; amount: number }> {
  charges: T[];
  snapshot: LeaseRentSnapshot;
}

type RentQuote =
  | { kind: 'fixed'; effectiveRatePerSqm: Prisma.Decimal | null }
  | {
      kind: 'per_sqm';
      area: Prisma.Decimal;
      rate: Prisma.Decimal;
      wholePesos: Prisma.Decimal;
    }
  | {
      kind: 'unpriced';
      area: Prisma.Decimal | null;
      effectiveRatePerSqm: Prisma.Decimal | null;
    };

function decimalNumber(value: Prisma.Decimal | null): number | null {
  return value === null ? null : value.toNumber();
}

function resolvedRate(input: UnitPricingInput): Prisma.Decimal | null {
  // Zero is a rate. Null means unset. `||` would treat zero as missing.
  return input.ratePerSqmOverride !== null ? input.ratePerSqmOverride : input.defaultRatePerSqm;
}

function quoteUnit(input: UnitPricingInput): RentQuote {
  const rate = resolvedRate(input);
  if (input.pricingBasis === PricingBasis.FIXED) {
    return { kind: 'fixed', effectiveRatePerSqm: rate };
  }

  const area = input.floorAreaSqm;
  if (area !== null && area.gt(0) && rate !== null) {
    return {
      kind: 'per_sqm',
      area,
      rate,
      wholePesos: area.times(rate).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP),
    };
  }

  return { kind: 'unpriced', area, effectiveRatePerSqm: rate };
}

function perSqmGap(input: UnitPricingInput): string | null {
  if (input.pricingBasis !== PricingBasis.PER_SQM) return null;

  const areaOk = input.floorAreaSqm !== null && input.floorAreaSqm.gt(0);
  const rate = resolvedRate(input);
  const rateMissing = rate === null;
  const rateNegative = rate !== null && rate.isNegative();
  if (areaOk && !rateMissing && !rateNegative) return null;

  const parts: string[] = [];
  if (!areaOk) parts.push(AREA_REQUIRED);
  if (rateMissing) parts.push(RATE_REQUIRED);
  else if (rateNegative) parts.push(NEGATIVE_RATE);
  return parts.join(' ');
}

function throwIf(message: string | null): void {
  if (message) throw new BadRequestException(message);
}

function columnsOf(input: UnitPricingInput): UnitPricingColumns {
  return {
    pricingBasis: input.pricingBasis,
    floorAreaSqm: input.floorAreaSqm,
    ratePerSqmOverride: input.ratePerSqmOverride,
  };
}

function fixedSnapshot(monthlyRent: Prisma.Decimal): LeaseRentSnapshot {
  return {
    rentPricingBasis: PricingBasis.FIXED,
    monthlyRent,
    rentFloorAreaSqm: null,
    rentRatePerSqm: null,
  };
}

function perSqmSnapshot(quote: Extract<RentQuote, { kind: 'per_sqm' }>, monthlyRent: Prisma.Decimal): LeaseRentSnapshot {
  return {
    rentPricingBasis: PricingBasis.PER_SQM,
    monthlyRent,
    rentFloorAreaSqm: quote.area,
    rentRatePerSqm: quote.rate,
  };
}

function sumAmounts(charges: readonly { amount: number }[]): Prisma.Decimal {
  return charges.reduce((total, line) => total.plus(line.amount), new Prisma.Decimal(0));
}

function pricedQuote(input: UnitPricingInput): Extract<RentQuote, { kind: 'per_sqm' }> | { kind: 'fixed' } {
  const quote = quoteUnit(input);
  if (quote.kind === 'unpriced' || (quote.kind === 'per_sqm' && quote.rate.isNegative())) {
    throw new BadRequestException(perSqmGap(input) ?? RATE_REQUIRED);
  }
  if (quote.kind === 'fixed') return { kind: 'fixed' };
  return quote;
}

export function viewUnitRent(input: UnitPricingInput): UnitRentView {
  const quote = quoteUnit(input);
  const effective = quote.kind === 'per_sqm' ? quote.rate : quote.effectiveRatePerSqm;
  return {
    pricingBasis: input.pricingBasis,
    floorAreaSqm: decimalNumber(input.floorAreaSqm),
    ratePerSqmOverride: decimalNumber(input.ratePerSqmOverride),
    effectiveRatePerSqm: decimalNumber(effective),
    computedMonthlyRent: quote.kind === 'per_sqm' ? quote.wholePesos.toNumber() : null,
  };
}

export function acceptUnitPricing(input: UnitPricingInput): UnitPricingColumns {
  if (input.pricingBasis === PricingBasis.FIXED) {
    const parts: string[] = [];
    if (input.floorAreaSqm !== null && !input.floorAreaSqm.gt(0)) parts.push(AREA_POSITIVE);
    if (input.ratePerSqmOverride !== null && input.ratePerSqmOverride.isNegative()) parts.push(NEGATIVE_RATE);
    throwIf(parts.length > 0 ? parts.join(' ') : null);
    return columnsOf(input);
  }

  pricedQuote(input);
  return columnsOf(input);
}

export function snapshotLeaseRent(unit: UnitPricingInput, offeredMonthlyRent: Prisma.Decimal): LeaseRentSnapshot {
  const quote = pricedQuote(unit);
  if (quote.kind === 'fixed') return fixedSnapshot(offeredMonthlyRent);
  return perSqmSnapshot(quote, quote.wholePesos);
}

export function priceOnboardingCharges<T extends { billType: BillType; amount: number }>(
  unit: UnitPricingInput,
  charges: readonly T[],
): PricedOnboardingRent<T> {
  const quote = pricedQuote(unit);
  if (quote.kind === 'fixed') {
    return {
      charges: charges.map((line) => ({ ...line })),
      snapshot: fixedSnapshot(sumAmounts(charges)),
    };
  }

  const rentLines = charges.filter((line) => line.billType === BillType.RENT);
  if (rentLines.length !== 1) {
    throw new BadRequestException('A per-sqm unit has one rent charge.');
  }

  const wholePesos = quote.wholePesos.toNumber();
  const priced = charges.map((line) =>
    line.billType === BillType.RENT ? { ...line, amount: wholePesos } : { ...line },
  );
  return {
    charges: priced,
    snapshot: perSqmSnapshot(quote, sumAmounts(priced)),
  };
}

export function assertLeaseRentEditable(
  existing: { rentPricingBasis: PricingBasis },
  patch: { monthlyRent?: number },
): void {
  if (existing.rentPricingBasis === PricingBasis.PER_SQM && patch.monthlyRent !== undefined) {
    throw new BadRequestException('Per-sqm rent is fixed at signing. Create a new lease to change it.');
  }
}

export function toLeaseRentWire(row: {
  rentPricingBasis: PricingBasis;
  rentFloorAreaSqm: Prisma.Decimal | null;
  rentRatePerSqm: Prisma.Decimal | null;
}): LeaseRentWire {
  return {
    rentPricingBasis: row.rentPricingBasis,
    rentFloorAreaSqm: decimalNumber(row.rentFloorAreaSqm),
    rentRatePerSqm: decimalNumber(row.rentRatePerSqm),
  };
}
