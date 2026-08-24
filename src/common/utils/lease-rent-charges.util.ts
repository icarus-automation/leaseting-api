import { BillType, Prisma } from '@prisma/client';

/** One line of the rent breakdown snapshotted onto a lease at onboarding. */
export interface LeaseRentCharge {
  name: string;
  billType: BillType;
  description?: string;
  amount: number;
}

/**
 * `leases.rent_charges` is free-form JSON, so it is validated on the way out
 * rather than trusted. Anything that is not a well-formed list of lines reads
 * as "no breakdown". `monthlyRent` remains authoritative either way, so a bad
 * snapshot must never take a lease or statement screen down with it.
 */
export function toRentCharges(value: Prisma.JsonValue | null): LeaseRentCharge[] | null {
  if (!Array.isArray(value)) return null;
  const lines: LeaseRentCharge[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
    const { name, billType, description, amount } = entry as Record<string, unknown>;
    if (typeof name !== 'string' || typeof amount !== 'number') return null;
    lines.push({
      name,
      billType: isBillType(billType) ? billType : BillType.OTHER,
      ...(typeof description === 'string' && description ? { description } : {}),
      amount,
    });
  }
  return lines.length > 0 ? lines : null;
}

function isBillType(value: unknown): value is BillType {
  return typeof value === 'string' && Object.values(BillType).includes(value as BillType);
}
