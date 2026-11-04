export type PlateCheckReason = 'valid' | 'lapsed' | 'none';

export interface PassPeriod {
  periodStart: Date;
  periodEnd: Date;
}

/** UTC calendar day. Callers pass dates already stored as UTC midnights. */
export function utcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function addDays(day: Date, days: number): Date {
  const start = utcDay(day);
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + days));
}

/**
 * Same day next month, clamped to that month's length.
 * 31 Jan becomes 28 Feb, or 29 Feb in a leap year. The returned day is covered.
 */
export function addCalendarMonth(day: Date): Date {
  const start = utcDay(day);
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth();
  const date = start.getUTCDate();
  const lastDay = new Date(Date.UTC(year, month + 2, 0)).getUTCDate();
  return new Date(Date.UTC(year, month + 1, Math.min(date, lastDay)));
}

export function plateDisplay(typed: string): string {
  return typed.trim().toUpperCase();
}

/** Uppercase, then drop spaces and dashes. "ABc-123" and "ABC 123" both match "ABC123". */
export function plateMatchKey(typed: string): string {
  return plateDisplay(typed).replace(/[\s-]/g, '');
}

export function passCovers(paidUntil: Date, graceDays: number, today: Date): boolean {
  const lastCovered = addDays(paidUntil, graceDays);
  return utcDay(today).getTime() <= lastCovered.getTime();
}

export function plateCheckReason(
  pass: { paidUntil: Date } | null,
  graceDays: number,
  today: Date,
): PlateCheckReason {
  if (!pass) return 'none';
  return passCovers(pass.paidUntil, graceDays, today) ? 'valid' : 'lapsed';
}

export function firstPassPeriod(paymentDay: Date): PassPeriod {
  const start = utcDay(paymentDay);
  return { periodStart: start, periodEnd: addCalendarMonth(start) };
}

/**
 * A pass that still covers the payment day keeps its paid-through day and adds a month to it.
 * The new period starts the next day, so the already-paid day is not sold again and the days
 * after it are not dropped. A lapsed pass starts over on the payment day.
 */
export function renewedPassPeriod(paidUntil: Date, paymentDay: Date, graceDays: number): PassPeriod {
  const paidThrough = utcDay(paidUntil);
  if (passCovers(paidThrough, graceDays, paymentDay)) {
    return { periodStart: addDays(paidThrough, 1), periodEnd: addCalendarMonth(paidThrough) };
  }
  return firstPassPeriod(paymentDay);
}
