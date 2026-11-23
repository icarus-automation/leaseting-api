import { Prisma } from '@prisma/client';

/** A value safe to store on an audit snapshot: a name, status, amount, or date. */
export type AuditDisplay = string | number | null;

export function money(value: { toFixed(digits: number): string } | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value.toFixed(2);
}

/** Calendar day for a date-only column stored at UTC midnight. */
export function isoDay(value: Date | null | undefined): string | null {
  if (!value) return null;
  return value.toISOString().slice(0, 10);
}

/**
 * Before and after containing only the fields that differ. Null when nothing
 * a person would read has changed.
 */
export function changedFields(
  pairs: Record<string, readonly [AuditDisplay, AuditDisplay]>,
): { before: Prisma.InputJsonObject; after: Prisma.InputJsonObject } | null {
  const before: Record<string, AuditDisplay> = {};
  const after: Record<string, AuditDisplay> = {};
  for (const [key, [from, to]] of Object.entries(pairs)) {
    if (from === to) continue;
    before[key] = from;
    after[key] = to;
  }
  return Object.keys(before).length === 0 ? null : { before, after };
}
