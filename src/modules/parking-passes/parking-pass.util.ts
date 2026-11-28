export type PlateCheckReason = 'valid' | 'lapsed' | 'none';

export interface PassPeriod {
  periodStart: Date;
  periodEnd: Date;
  /** The day of the month this run of months ends on. Stored on the payment for the next renewal. */
  anchorDay: number;
}

/** The month a PARKING_PASS bill pays for, keyed by the day after the paid-through date. */
export interface PassBillTerms {
  billingPeriod: Date;
  dueDate: Date;
}

/**
 * Why an open pass bill needs a person to look at it. The bill stays open because it
 * has payments or a submission, so it could not be cancelled when the pass changed.
 */
export type PassBillReviewReason = 'pass-ended' | 'month-covered' | 'auto-renew-off';

/** UTC calendar day. Callers pass dates already stored as UTC midnights. */
export function utcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function addDays(day: Date, days: number): Date {
  const start = utcDay(day);
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + days));
}

/**
 * The anchor day in the month after `day`, clamped to that month's length. The returned
 * day is covered. The anchor is the day a run of months started, so a clamped month does
 * not shorten the ones after it: from 31 Jan a pass runs to 28 Feb (29 Feb in a leap
 * year), then 31 Mar, then 30 Apr. Left out, the anchor is `day`'s own day of the month.
 */
export function addCalendarMonth(day: Date, anchorDay = utcDay(day).getUTCDate()): Date {
  const start = utcDay(day);
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 2, 0)).getUTCDate();
  return new Date(Date.UTC(year, month + 1, Math.min(anchorDay, lastDay)));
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

/** A new run of months, anchored on the payment day. */
export function firstPassPeriod(paymentDay: Date): PassPeriod {
  const start = utcDay(paymentDay);
  const anchorDay = start.getUTCDate();
  return { periodStart: start, periodEnd: addCalendarMonth(start, anchorDay), anchorDay };
}

/**
 * A pass that still covers the payment day keeps its paid-through day and adds a month to it,
 * ending on the run's anchor day. The new period starts the next day, so the already-paid day
 * is not sold again and the days after it are not dropped. A lapsed pass starts over on the
 * payment day, which anchors the new run.
 */
export function renewedPassPeriod(
  pass: { paidUntil: Date; anchorDay: number },
  paymentDay: Date,
  graceDays: number,
): PassPeriod {
  const paidThrough = utcDay(pass.paidUntil);
  if (passCovers(paidThrough, graceDays, paymentDay)) {
    return {
      periodStart: addDays(paidThrough, 1),
      periodEnd: addCalendarMonth(paidThrough, pass.anchorDay),
      anchorDay: pass.anchorDay,
    };
  }
  return firstPassPeriod(paymentDay);
}

/**
 * The next month's bill: the calendar month after `paidUntil`, due on `paidUntil`. The
 * period that payment actually buys is worked out when the bill is paid, so a pass that
 * lapsed first starts again on the payment day.
 */
export function passBillTerms(paidUntil: Date): PassBillTerms {
  const paidThrough = utcDay(paidUntil);
  return { billingPeriod: addDays(paidThrough, 1), dueDate: paidThrough };
}

/** The charge name on a pass bill, so two passes on one lease read apart everywhere a bill is listed. */
export function passBillLabel(plate: string): string {
  return `Parking pass ${plate}`;
}

/**
 * Null when the open bill is the pass's next month as expected. A bill whose month is
 * already covered, or whose pass has ended, always needs review: those are cancelled
 * unless payments or a submission keep them. With auto-renew off, an untouched bill is
 * one an admin raised by hand, so only a bill with payments or a submission is flagged.
 */
export function passBillReviewReason(
  bill: { billingPeriod: Date | null; hasActivity: boolean },
  pass: { paidUntil: Date; endedAt: Date | null; autoRenew: boolean },
): PassBillReviewReason | null {
  if (pass.endedAt) return 'pass-ended';
  if (bill.billingPeriod?.getTime() !== passBillTerms(pass.paidUntil).billingPeriod.getTime()) {
    return 'month-covered';
  }
  if (!pass.autoRenew && bill.hasActivity) return 'auto-renew-off';
  return null;
}
