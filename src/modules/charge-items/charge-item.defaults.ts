import { BillType, Prisma } from '@prisma/client';

export const DEFAULT_CHARGE_ITEMS: { name: string; billType: BillType }[] = [
  { name: 'Monthly Rent', billType: BillType.RENT },
  { name: 'Parking', billType: BillType.OTHER },
  { name: 'Association Dues', billType: BillType.ASSOCIATION_DUES },
  { name: 'Storage', billType: BillType.OTHER },
  { name: 'Internet', billType: BillType.INTERNET },
  { name: 'Security Deposit', billType: BillType.OTHER },
  { name: 'Key Deposit', billType: BillType.OTHER },
  { name: 'Late fee', billType: BillType.OTHER },
  { name: 'Other', billType: BillType.OTHER },
];

export async function ensureDefaultChargeItems(
  tx: Prisma.TransactionClient,
  organizationId: string,
  createdAt?: Date,
): Promise<void> {
  await tx.chargeItem.createMany({
    data: DEFAULT_CHARGE_ITEMS.map((item) => ({
      organizationId,
      ...item,
      ...(createdAt ? { createdAt } : {}),
    })),
    skipDuplicates: true,
  });
}
