import { BadRequestException } from '@nestjs/common';
import { BillType, Prisma } from '@prisma/client';

import type { UtilityDetailDTO } from './dto/utility-detail.dto';

export const UTILITY_BILL_TYPES: readonly BillType[] = [BillType.ELECTRICITY, BillType.WATER];

/**
 * What the landlord's VAT and withholding are both charged on. Passing
 * sub-metered usage straight through is not income, but an admin fee is.
 * Whether the taxes cover the fee alone or the whole charge (usage plus fee)
 * is the landlord's accountant's call.
 */
export const UTILITY_TAX_BASES = ['WHOLE_CHARGE', 'ADMIN_FEE'] as const;
export type UtilityTaxBasis = (typeof UTILITY_TAX_BASES)[number];
export const DEFAULT_UTILITY_TAX_BASIS: UtilityTaxBasis = 'WHOLE_CHARGE';

export interface UtilityBreakdown {
  consumed: Prisma.Decimal;
  /** The usage charge: consumed × rate. */
  subtotal: Prisma.Decimal;
  adminFee: Prisma.Decimal;
  vat: Prisma.Decimal;
  wht: Prisma.Decimal;
  /** What the bill charges: subtotal + admin fee + VAT − withholding. */
  total: Prisma.Decimal;
}

/**
 * The utility detail a bill stores. The amounts are worked out once, when the
 * bill is created, and never again from rates or settings that change later.
 * Bills stored before the amounts were added carry the rates only.
 */
export interface StoredUtilityDetail {
  periodFrom: string;
  periodTo: string;
  previousReading: string;
  presentReading: string;
  multiplier: string;
  adminFeeRate?: string;
  vatRate: string;
  taxBasis?: UtilityTaxBasis;
  whtRate: string;
  consumed?: string;
  subtotal?: string;
  adminFee?: string;
  vat?: string;
  wht?: string;
  totalBillAmount?: string;
  totalConsumption?: string;
}

export interface UtilityChargeLine {
  label: string;
  amount: string;
}

export function computeUtilityBreakdown(detail: UtilityDetailDTO): UtilityBreakdown {
  const previous = new Prisma.Decimal(detail.previousReading);
  const present = new Prisma.Decimal(detail.presentReading);
  if (present.lessThan(previous)) {
    throw new BadRequestException('Present reading must be greater than or equal to the previous reading');
  }

  const consumed = present.minus(previous);
  const subtotal = consumed.times(detail.multiplier).toDecimalPlaces(2);
  const adminFee = subtotal.times(detail.adminFeeRate ?? 0).toDecimalPlaces(2);
  const taxBase = resolveTaxBasis(detail.taxBasis) === 'ADMIN_FEE' ? adminFee : subtotal.plus(adminFee);
  const vat = taxBase.times(detail.vatRate ?? 0).toDecimalPlaces(2);
  const wht = taxBase.times(detail.whtRate ?? 0).toDecimalPlaces(2);
  const total = subtotal.plus(adminFee).plus(vat).minus(wht).toDecimalPlaces(2);
  return { consumed, subtotal, adminFee, vat, wht, total };
}

export function assertUtilityBillType(type: BillType): void {
  if (!UTILITY_BILL_TYPES.includes(type)) {
    throw new BadRequestException('Meter readings only apply to electricity and water bills');
  }
}

/** A utility bill's amount and the detail stored with it, its breakdown included. */
export function utilityBillFields(detail: UtilityDetailDTO): {
  amount: Prisma.Decimal;
  utilityDetail: Prisma.InputJsonObject;
} {
  const breakdown = computeUtilityBreakdown(detail);
  return { amount: breakdown.total, utilityDetail: toUtilityDetailJson(detail, breakdown) };
}

export function toUtilityDetailJson(detail: UtilityDetailDTO, breakdown: UtilityBreakdown): Prisma.InputJsonObject {
  return {
    periodFrom: detail.periodFrom,
    periodTo: detail.periodTo,
    previousReading: detail.previousReading.toFixed(2),
    presentReading: detail.presentReading.toFixed(2),
    multiplier: String(detail.multiplier),
    adminFeeRate: String(detail.adminFeeRate ?? 0),
    vatRate: String(detail.vatRate ?? 0),
    taxBasis: resolveTaxBasis(detail.taxBasis),
    whtRate: String(detail.whtRate ?? 0),
    consumed: breakdown.consumed.toFixed(2),
    subtotal: breakdown.subtotal.toFixed(2),
    adminFee: breakdown.adminFee.toFixed(2),
    vat: breakdown.vat.toFixed(2),
    wht: breakdown.wht.toFixed(2),
    ...(detail.totalBillAmount != null && { totalBillAmount: detail.totalBillAmount.toFixed(2) }),
    ...(detail.totalConsumption != null && { totalConsumption: detail.totalConsumption.toFixed(2) }),
  };
}

/** The tax basis a stored detail was billed with, for an edit that does not name one. */
export function storedTaxBasis(value: Prisma.JsonValue | null): UtilityTaxBasis | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const basis = (value as Record<string, unknown>)['taxBasis'];
  return UTILITY_TAX_BASES.find((known) => known === basis);
}

/**
 * The lines a utility bill shows wherever it is read: Subtotal, Admin fee, VAT,
 * Withholding (as a minus), then Total. Lines that come to zero are left out.
 * A bill stored without amounts has no lines.
 */
export function utilityChargeLines(detail: StoredUtilityDetail, total: Prisma.Decimal): UtilityChargeLine[] {
  if (detail.subtotal == null) return [];
  const lines: UtilityChargeLine[] = [
    { label: 'Subtotal', amount: detail.subtotal },
    { label: 'Admin fee', amount: detail.adminFee ?? '0' },
    { label: `VAT (${percentLabel(detail.vatRate)})`, amount: detail.vat ?? '0' },
    { label: `Withholding (${percentLabel(detail.whtRate)})`, amount: new Prisma.Decimal(detail.wht ?? 0).negated().toFixed(2) },
  ];
  return [
    ...lines.filter((line) => !new Prisma.Decimal(line.amount).isZero()),
    { label: 'Total', amount: total.toFixed(2) },
  ];
}

/** A stored fraction as a percent, such as "0.12" as "12%" or "0.125" as "12.5%". */
export function percentLabel(rate: string | undefined): string {
  return `${new Prisma.Decimal(rate ?? 0).times(100).toDecimalPlaces(2).toString()}%`;
}

function resolveTaxBasis(basis: UtilityTaxBasis | undefined): UtilityTaxBasis {
  return basis ?? DEFAULT_UTILITY_TAX_BASIS;
}
