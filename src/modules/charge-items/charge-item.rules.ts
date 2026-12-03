import { BadRequestException } from '@nestjs/common';
import { BillType, ChargeFrequency, ChargeItemSystemKey, Prisma } from '@prisma/client';

/** A transaction or the tenant client: either can list charge items. */
interface ChargeItemClient {
  chargeItem: { findMany(args: Prisma.ChargeItemFindManyArgs): PromiseLike<unknown[]> };
}

interface ChargeLineRef {
  chargeItemId?: string | null;
  name: string;
}

interface ChargeItemKind {
  id: string;
  name: string;
  billType: BillType;
  frequency: ChargeFrequency;
  systemKey: ChargeItemSystemKey | null;
  isArchived: boolean;
  isDeposit: boolean;
}

const CHARGE_ITEM_KIND_SELECT = {
  id: true,
  name: true,
  billType: true,
  frequency: true,
  systemKey: true,
  isArchived: true,
  isDeposit: true,
} as const;

/**
 * Why a charge item cannot be tracked as a refundable deposit, or null when it can.
 * A deposit is billed once, as Other, so its bill never joins rent or late fees.
 */
export function depositItemRefusal(item: Pick<ChargeItemKind, 'frequency' | 'billType'>): string | null {
  if (item.frequency !== ChargeFrequency.ONE_TIME) {
    return 'A refundable deposit is billed once. Make it a one-time charge, or turn off Track as refundable deposit.';
  }
  if (item.billType !== BillType.OTHER) {
    return 'A refundable deposit is billed as Other. Change its bill type, or turn off Track as refundable deposit.';
  }
  return null;
}

/** Refundable deposits are held per lease, so an ownership bill cannot be one. */
export const OWNERSHIP_DEPOSIT_REFUSAL =
  'Refundable deposits are tracked on leases. Pick another charge for this owner.';

/** What bills a system item, for the messages that refuse changing or picking it. */
const SYSTEM_ITEM_PURPOSE: Record<ChargeItemSystemKey, { postedBy: string; whereSet: string }> = {
  [ChargeItemSystemKey.LATE_FEE]: {
    postedBy: 'late fees post as it',
    whereSet: 'is added by late fees when rent is overdue',
  },
  [ChargeItemSystemKey.SECURITY_DEPOSIT]: {
    postedBy: 'the onboarding deposit step bills as it',
    whereSet: 'is set in the deposit step of onboarding',
  },
};

export function systemItemLockedMessage(item: { name: string; systemKey: ChargeItemSystemKey }): string {
  return `${item.name} is a system charge item: ${SYSTEM_ITEM_PURPOSE[item.systemKey].postedBy}, so it can't be changed, archived, or created again.`;
}

/** Why a charge item cannot be a lease line, or null when it can. */
export function leaseLineRefusal(item: Pick<ChargeItemKind, 'name' | 'frequency' | 'systemKey'>): string | null {
  if (item.systemKey) {
    return `${item.name} ${SYSTEM_ITEM_PURPOSE[item.systemKey].whereSet}. It can't be part of a lease's monthly charges.`;
  }
  if (item.frequency === ChargeFrequency.ONE_TIME) {
    return `${item.name} is a one-time charge. Lease terms are billed every month, so bill it on its own.`;
  }
  return null;
}

/**
 * Why a charge item cannot name a bill staff raise by hand, or null when it can. Monthly
 * and one-time items both can; system items are billed by Leaseting alone.
 */
export function manualBillChargeRefusal(item: Pick<ChargeItemKind, 'name' | 'systemKey' | 'isArchived'>): string | null {
  if (item.systemKey) return `${item.name} ${SYSTEM_ITEM_PURPOSE[item.systemKey].whereSet}. Pick another charge.`;
  if (item.isArchived) return `${item.name} is archived. Restore it in Settings › Charge items, or pick another charge.`;
  return null;
}

/** Why a charge item cannot be a one-time move-in charge, or null when it can. */
export function oneTimeChargeRefusal(item: Pick<ChargeItemKind, 'name' | 'frequency' | 'systemKey' | 'isArchived'>): string | null {
  const refusal = manualBillChargeRefusal(item);
  if (refusal) return refusal;
  if (item.frequency === ChargeFrequency.MONTHLY) {
    return `${item.name} is a monthly charge. Add it to lease terms instead.`;
  }
  return null;
}

const normalized = (name: string) => name.trim().toLowerCase();

async function findChargeItems(client: ChargeItemClient, where: Prisma.ChargeItemWhereInput): Promise<ChargeItemKind[]> {
  return (await client.chargeItem.findMany({ where, select: CHARGE_ITEM_KIND_SELECT })) as ChargeItemKind[];
}

/**
 * Lease terms become the monthly rent bill, so every line must be a monthly charge item.
 * A line that names a one-time or system item without linking it is refused too.
 */
export async function assertMonthlyChargeLines(client: ChargeItemClient, lines: ChargeLineRef[]): Promise<void> {
  const ids = lines.map((line) => line.chargeItemId).filter((id): id is string => Boolean(id));
  const items = await findChargeItems(client, {
    OR: [{ id: { in: ids } }, { frequency: ChargeFrequency.ONE_TIME }, { systemKey: { not: null } }],
  });

  for (const line of lines) {
    const item = line.chargeItemId
      ? items.find((candidate) => candidate.id === line.chargeItemId)
      : items.find((candidate) => normalized(candidate.name) === normalized(line.name));
    if (line.chargeItemId && !item) throw new BadRequestException('Charge item not found');
    const refusal = item ? leaseLineRefusal(item) : null;
    if (refusal) throw new BadRequestException(refusal);
  }
}

export interface OneTimeChargeLine {
  chargeItemId: string;
  name: string;
  billType: BillType;
  description?: string;
  amount: number;
}

/**
 * Which charge items are refundable deposits now. Move-in completion reads this instead
 * of the saved step, so drafts saved before deposit tracking still bill deposits as such.
 */
export async function depositChargeItemIds(client: ChargeItemClient, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const items = await findChargeItems(client, { id: { in: ids }, isDeposit: true });
  return new Set(items.map((item) => item.id));
}

/**
 * One-time charges billed at move-in, each its own bill. Every line names a live
 * one-time item; its name and bill type are copied from the item, so the bill reads as
 * the item does today.
 */
export async function resolveOneTimeChargeLines(
  client: ChargeItemClient,
  lines: OneTimeChargeLine[],
): Promise<OneTimeChargeLine[]> {
  if (lines.length === 0) return [];
  const items = await findChargeItems(client, { id: { in: lines.map((line) => line.chargeItemId) } });
  return lines.map((line) => {
    const item = items.find((candidate) => candidate.id === line.chargeItemId);
    if (!item) throw new BadRequestException('Charge item not found');
    const refusal = oneTimeChargeRefusal(item);
    if (refusal) throw new BadRequestException(refusal);
    const description = line.description?.trim();
    return {
      chargeItemId: item.id,
      name: item.name,
      billType: item.billType,
      ...(description ? { description } : {}),
      amount: line.amount,
    };
  });
}
