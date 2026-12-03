import { BillType, ChargeFrequency, ChargeItem, ChargeItemSystemKey, Prisma } from '@prisma/client';

/**
 * The items Leaseting bills by itself, one of each per organization. The security
 * deposit is always a refundable deposit, held on the lease's deposit ledger.
 */
export const SYSTEM_CHARGE_ITEMS: Record<ChargeItemSystemKey, { name: string; billType: BillType; isDeposit: boolean }> = {
  [ChargeItemSystemKey.LATE_FEE]: { name: 'Late fee', billType: BillType.OTHER, isDeposit: false },
  [ChargeItemSystemKey.SECURITY_DEPOSIT]: { name: 'Security Deposit', billType: BillType.OTHER, isDeposit: true },
};

const systemItem = (systemKey: ChargeItemSystemKey) => ({
  ...SYSTEM_CHARGE_ITEMS[systemKey],
  frequency: ChargeFrequency.ONE_TIME,
  systemKey,
});

/**
 * The starter catalog a new organization begins with. There is no catch-all
 * "Other" item: the general OTHER bill type already covers one-off charges.
 * Parking is named "Monthly parking" so it reads apart from parking-pass bills.
 */
export const DEFAULT_CHARGE_ITEMS: {
  name: string;
  billType: BillType;
  frequency: ChargeFrequency;
  systemKey?: ChargeItemSystemKey;
  isDeposit?: boolean;
}[] = [
  { name: 'Monthly Rent', billType: BillType.RENT, frequency: ChargeFrequency.MONTHLY },
  { name: 'Monthly parking', billType: BillType.OTHER, frequency: ChargeFrequency.MONTHLY },
  { name: 'Association Dues', billType: BillType.ASSOCIATION_DUES, frequency: ChargeFrequency.MONTHLY },
  { name: 'Storage', billType: BillType.OTHER, frequency: ChargeFrequency.MONTHLY },
  { name: 'Internet', billType: BillType.INTERNET, frequency: ChargeFrequency.MONTHLY },
  systemItem(ChargeItemSystemKey.SECURITY_DEPOSIT),
  { name: 'Key Deposit', billType: BillType.OTHER, frequency: ChargeFrequency.ONE_TIME },
  systemItem(ChargeItemSystemKey.LATE_FEE),
];

/**
 * Seeds [DEFAULT_CHARGE_ITEMS] into an organization that has no charge items
 * yet, then makes sure both system items exist. Items are archived, never
 * deleted, so an organization with any item already has its catalog: re-runs
 * against it (seed scripts in production) add only a missing system item and
 * never rename or re-add starter items.
 */
export async function ensureDefaultChargeItems(
  tx: Prisma.TransactionClient,
  organizationId: string,
  createdAt?: Date,
): Promise<void> {
  const hasCatalog = await tx.chargeItem.findFirst({ where: { organizationId }, select: { id: true } });
  if (!hasCatalog) await createStarterCatalog(tx, organizationId, createdAt);
  for (const systemKey of Object.values(ChargeItemSystemKey)) {
    await ensureSystemChargeItem(tx, organizationId, systemKey);
  }
}

async function createStarterCatalog(tx: Prisma.TransactionClient, organizationId: string, createdAt?: Date): Promise<void> {
  await tx.chargeItem.createMany({
    data: DEFAULT_CHARGE_ITEMS.map((item) => ({
      organizationId,
      ...item,
      ...(createdAt ? { createdAt } : {}),
    })),
    skipDuplicates: true,
  });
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
  const { name, billType, isDeposit } = SYSTEM_CHARGE_ITEMS[systemKey];
  return client.chargeItem.upsert({
    where: { organizationId_name: { organizationId, name } },
    create: { organizationId, name, billType, frequency: ChargeFrequency.ONE_TIME, systemKey, isDeposit },
    // An adopted deposit item becomes one-time OTHER, as every refundable deposit is.
    update: {
      systemKey,
      frequency: ChargeFrequency.ONE_TIME,
      isArchived: false,
      ...(isDeposit && { billType, isDeposit }),
    },
  });
}
