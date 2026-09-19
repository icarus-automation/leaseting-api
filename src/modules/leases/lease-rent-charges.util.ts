import { BillType, Prisma } from '@prisma/client';

export interface LeaseRentCharge {
  name: string;
  billType: BillType;
  description?: string;
  amount: number;
}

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
