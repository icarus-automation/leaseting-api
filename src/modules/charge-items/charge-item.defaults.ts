import { BillType, ChargeFrequency, ChargeItem, ChargeItemSystemKey, Prisma } from '@prisma/client';

/** The items Leaseting bills by itself, one of each per organization. */
export const SYSTEM_CHARGE_ITEMS: Record<ChargeItemSystemKey, { name: string; billType: BillType }> = {
  [ChargeItemSystemKey.LATE_FEE]: { name: 'Late fee', billType: BillType.OTHER },
  [ChargeItemSystemKey.SECURITY_DEPOSIT]: { name: 'Security Deposit', billType: BillType.OTHER },
};

const systemItem = (systemKey: ChargeItemSystemKey) => ({
  ...SYSTEM_CHARGE_ITEMS[systemKey],
  frequency: ChargeFrequency.ONE_TIME,
  systemKey,
});

export const DEFAULT_CHARGE_ITEMS: {
  name: string;
  billType: BillType;
  frequency: ChargeFrequency;
  systemKey?: ChargeItemSystemKey;
}[] = [
  { name: 'Monthly Rent', billType: BillType.RENT, frequency: ChargeFrequency.MONTHLY },
  { name: 'Parking', billType: BillType.OTHER, frequency: ChargeFrequency.MONTHLY },
  { name: 'Association Dues', billType: BillType.ASSOCIATION_DUES, frequency: ChargeFrequency.MONTHLY },
  { name: 'Storage', billType: BillType.OTHER, frequency: ChargeFrequency.MONTHLY },
  { name: 'Internet', billType: BillType.INTERNET, frequency: ChargeFrequency.MONTHLY },
  systemItem(ChargeItemSystemKey.SECURITY_DEPOSIT),
  { name: 'Key Deposit', billType: BillType.OTHER, frequency: ChargeFrequency.ONE_TIME },
  systemItem(ChargeItemSystemKey.LATE_FEE),
  { name: 'Other', billType: BillType.OTHER, frequency: ChargeFrequency.MONTHLY },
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
  for (const systemKey of Object.values(ChargeItemSystemKey)) {
    await ensureSystemChargeItem(tx, organizationId, systemKey);
  }
}

/** A transaction or the tenant client: either has these charge item calls. */
interface ChargeItemClient {
  chargeItem: {
    findFirst(args: Prisma.ChargeItemFindFirstArgs): PromiseLike<ChargeItem | null>;
    upsert(args: Prisma.ChargeItemUpsertArgs): PromiseLike<ChargeItem>;
  };
}

/**
 * The organization's system item for `systemKey`. Default items create it; this also
 * covers an organization whose defaults were skipped because it already had an item of
 * that name, which then becomes the system item.
 */
export async function ensureSystemChargeItem(
  client: ChargeItemClient,
  organizationId: string,
  systemKey: ChargeItemSystemKey,
): Promise<ChargeItem> {
  const existing = await client.chargeItem.findFirst({ where: { organizationId, systemKey } });
  if (existing) return existing;
  const { name, billType } = SYSTEM_CHARGE_ITEMS[systemKey];
  return client.chargeItem.upsert({
    where: { organizationId_name: { organizationId, name } },
    create: { organizationId, name, billType, frequency: ChargeFrequency.ONE_TIME, systemKey },
    update: { systemKey, frequency: ChargeFrequency.ONE_TIME, isArchived: false },
  });
}
