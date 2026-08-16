/**
 * Pure date helpers for automated billing. Everything works on date-only
 * values pinned to UTC midnight, matching how Prisma returns @db.Date columns.
 */

/**
 * Date-only "today" in Asia/Manila (fixed UTC+8, no DST). Schedulers use this
 * instead of dateOnlyToday() so a run between 00:00–08:00 Manila doesn't
 * compute yesterday's date from the UTC clock.
 */
export function manilaToday(): Date {
  return new Date(new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10));
}

/** First day of the month containing `date`. */
export function periodStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/**
 * The three billing periods a daily run may need to touch: last month is the
 * catch-up horizon after downtime, next month is what makes "generate 7 days
 * ahead" work for due days early in the month (due Aug 3 → created Jul 27).
 * Anything older is deliberately never backfilled.
 */
export function candidatePeriods(today: Date): [Date, Date, Date] {
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  return [
    new Date(Date.UTC(year, month - 1, 1)),
    new Date(Date.UTC(year, month, 1)),
    new Date(Date.UTC(year, month + 1, 1)),
  ];
}

/**
 * The rent due date inside a billing period: the lease's dueDay clamped to the
 * month's length, so "every 31st" bills on Feb 28/29 instead of skipping.
 */
export function rentDueDate(period: Date, dueDay: number): Date {
  const year = period.getUTCFullYear();
  const month = period.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(dueDay, lastDay)));
}

export function addDaysUtc(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function diffDaysUtc(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000));
}

/** Stable per-lease month key for "is this month already billed?" checks. */
export function monthKey(leaseId: string, date: Date): string {
  return `${leaseId}:${date.getUTCFullYear()}-${date.getUTCMonth()}`;
}
