import { ConflictException } from '@nestjs/common';
import { BillType } from '@prisma/client';

import { BILL_TYPE_LABELS } from '../bills/bill-type-labels.const';

/** Whether Leaseting bills a lease's electricity and water. */
export interface LeaseUtilityBilling {
  billsElectricity: boolean;
  billsWater: boolean;
}

/** A property's defaults for the utility billing of its new leases. */
export interface PropertyUtilityDefaults {
  billsElectricityByDefault: boolean;
  billsWaterByDefault: boolean;
}

export const PROPERTY_UTILITY_DEFAULTS_SELECT = {
  billsElectricityByDefault: true,
  billsWaterByDefault: true,
} as const;

/**
 * A new lease's utility billing: what the caller chose, otherwise the
 * property's defaults. The lease keeps the result; later changes to the
 * property's defaults never reach it.
 */
export function resolveLeaseUtilityBilling(
  property: PropertyUtilityDefaults,
  chosen: Partial<LeaseUtilityBilling> = {},
): LeaseUtilityBilling {
  return {
    billsElectricity: chosen.billsElectricity ?? property.billsElectricityByDefault,
    billsWater: chosen.billsWater ?? property.billsWaterByDefault,
  };
}

/** The lease setting that governs `type`, or null for a charge that is not a metered utility. */
export function utilityBillingField(type: BillType): keyof LeaseUtilityBilling | null {
  if (type === BillType.ELECTRICITY) return 'billsElectricity';
  if (type === BillType.WATER) return 'billsWater';
  return null;
}

/**
 * Refuses a new electricity or water bill on a lease where Leaseting does not
 * bill that utility. Other charges, and bills already raised, are not affected.
 */
export function assertLeaseBillsType(lease: LeaseUtilityBilling, type: BillType): void {
  const field = utilityBillingField(type);
  if (field === null || lease[field]) return;
  throw new ConflictException(
    `Leaseting doesn't bill ${BILL_TYPE_LABELS[type].toLowerCase()} on this lease. Turn it on under the lease's utility billing first.`,
  );
}

/** The same copied utility flags apply to condo ownership billing sources. */
export function assertOwnershipBillsType(ownership: LeaseUtilityBilling, type: BillType): void {
  const field = utilityBillingField(type);
  if (field === null || ownership[field]) return;
  throw new ConflictException(
    `Leaseting doesn't bill ${BILL_TYPE_LABELS[type].toLowerCase()} on this ownership. Turn it on under the owner's utility billing first.`,
  );
}
