import { Prisma } from '@prisma/client';

import { manilaCalendarYear } from '../../core/email/email-format';

/** `AR-2026-000123`. Six digits, never reused, never decremented. */
export function formatAcknowledgementNo(year: number, value: number): string {
  return `AR-${year}-${String(value).padStart(6, '0')}`;
}

/**
 * The next acknowledgement number for the Manila calendar year of `at`.
 * The counter only moves forward, inside the caller's transaction.
 */
export async function allocateAcknowledgementNo(
  tx: Prisma.TransactionClient,
  organizationId: string,
  at: Date = new Date(),
): Promise<string> {
  const year = manilaCalendarYear(at);
  const counter = await tx.acknowledgementCounter.upsert({
    where: { organizationId_year: { organizationId, year } },
    create: { organizationId, year, value: 1 },
    update: { value: { increment: 1 } },
  });
  return formatAcknowledgementNo(year, counter.value);
}
