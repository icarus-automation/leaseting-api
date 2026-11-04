import { BillType } from '@prisma/client';

export const BILL_TYPE_LABELS: Record<BillType, string> = {
  [BillType.RENT]: 'Rent',
  [BillType.ELECTRICITY]: 'Electricity',
  [BillType.WATER]: 'Water',
  [BillType.INTERNET]: 'Internet',
  [BillType.ASSOCIATION_DUES]: 'Association Dues',
  [BillType.OTHER]: 'Other Charges',
  [BillType.PARKING_PASS]: 'Parking Pass',
};

/**
 * Types staff may raise by hand, on a bill, a charge item, or a move-in charge line.
 * A PARKING_PASS bill only comes from its pass, which it extends when paid.
 */
export const MANUAL_BILL_TYPES: readonly BillType[] = Object.values(BillType).filter(
  (type) => type !== BillType.PARKING_PASS,
);

export const MANUAL_BILL_TYPE_MESSAGE =
  'Parking pass bills come from the parking pass. Pick another bill type.';

export function billLabel(bill: { type: BillType; chargeName: string | null }): string {
  return bill.chargeName ?? BILL_TYPE_LABELS[bill.type];
}
