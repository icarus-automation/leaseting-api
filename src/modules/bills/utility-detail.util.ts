import { BadRequestException } from '@nestjs/common';
import { BillType, Prisma } from '@prisma/client';

import { UtilityDetailDTO } from './dto/utility-detail.dto';

export const UTILITY_BILL_TYPES: readonly BillType[] = [BillType.ELECTRICITY, BillType.WATER];

export interface UtilityBreakdown {
  consumed: Prisma.Decimal;
  total: Prisma.Decimal;
  adminFee: Prisma.Decimal;
  vat: Prisma.Decimal;
  wht: Prisma.Decimal;
  /** total + admin fee + VAT − withholding tax — becomes the bill amount. */
  netDue: Prisma.Decimal;
}

/**
 * Mirrors the client's manual SOA math: consumed × rate = total, admin fee and
 * VAT added on top (both computed on the consumption subtotal), withholding
 * tax deducted. Each figure is rounded to centavos the same way their
 * spreadsheet did.
 */
export function computeUtilityBreakdown(detail: UtilityDetailDTO): UtilityBreakdown {
  const previous = new Prisma.Decimal(detail.previousReading);
  const present = new Prisma.Decimal(detail.presentReading);
  if (present.lessThan(previous)) {
    throw new BadRequestException('Present reading must be greater than or equal to the previous reading');
  }

  const consumed = present.minus(previous);
  const total = consumed.times(detail.multiplier).toDecimalPlaces(2);
  const adminFee = total.times(detail.adminFeeRate ?? 0).toDecimalPlaces(2);
  const vat = total.times(detail.vatRate ?? 0).toDecimalPlaces(2);
  const wht = total.times(detail.whtRate ?? 0).toDecimalPlaces(2);
  const netDue = total.plus(adminFee).plus(vat).minus(wht).toDecimalPlaces(2);
  return { consumed, total, adminFee, vat, wht, netDue };
}

export function assertUtilityBillType(type: BillType): void {
  if (!UTILITY_BILL_TYPES.includes(type)) {
    throw new BadRequestException('Meter readings only apply to electricity and water bills');
  }
}

/** Numbers stored as strings so the Json column never loses precision. */
export function toUtilityDetailJson(detail: UtilityDetailDTO): Prisma.InputJsonObject {
  return {
    periodFrom: detail.periodFrom,
    periodTo: detail.periodTo,
    previousReading: detail.previousReading.toFixed(2),
    presentReading: detail.presentReading.toFixed(2),
    multiplier: String(detail.multiplier),
    adminFeeRate: String(detail.adminFeeRate ?? 0),
    vatRate: String(detail.vatRate ?? 0),
    whtRate: String(detail.whtRate ?? 0),
    ...(detail.totalBillAmount != null && { totalBillAmount: detail.totalBillAmount.toFixed(2) }),
    ...(detail.totalConsumption != null && { totalConsumption: detail.totalConsumption.toFixed(2) }),
  };
}
