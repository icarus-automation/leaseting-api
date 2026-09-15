import { BillType } from '@prisma/client';

/** Human labels for bill types, shared by SOA lines and SMS reminders. */
export const BILL_TYPE_LABELS: Record<BillType, string> = {
  [BillType.RENT]: 'Rent',
  [BillType.ELECTRICITY]: 'Electricity',
  [BillType.WATER]: 'Water',
  [BillType.INTERNET]: 'Internet',
  [BillType.ASSOCIATION_DUES]: 'Association Dues',
  [BillType.OTHER]: 'Other Charges',
};

export function billLabel(bill: { type: BillType; chargeName: string | null }): string {
  return bill.chargeName ?? BILL_TYPE_LABELS[bill.type];
}
