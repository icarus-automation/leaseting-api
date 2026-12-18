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
 * Why an open pass bill needs a person to look at it: pass billing wanted to cancel it
 * when the pass changed, but payments or a submission keep it open.
 */
export type PassBillReviewReason = 'pass-ended' | 'month-covered' | 'auto-renew-off';

/** A guard against a runaway loop, far beyond any pass: twenty years of months in one sync. */
export const MAX_PASS_MONTHS_PER_SYNC = 240;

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

/** The next month's bill: the month after `paidUntil`, starting the day after and due on `paidUntil`. */
export function passBillTerms(paidUntil: Date): PassBillTerms {
  const paidThrough = utcDay(paidUntil);
  return { billingPeriod: addDays(paidThrough, 1), dueDate: paidThrough };
}

/** A PARKING_PASS bill that is not cancelled, paid or unpaid, as the month math reads it. */
export interface PassMonthBill {
  id: string;
  billingPeriod: Date;
}

/** A month the pass has paid for, at the counter (`billId` null) or through a bill. */
export interface PassPaidMonth {
  periodStart: Date;
  periodEnd: Date;
  anchorDay: number;
  billId: string | null;
}

/** What the month math needs to know about one pass. */
export interface PassBillingState {
  paidUntil: Date;
  graceDays: number;
  paid: readonly PassPaidMonth[];
  bills: readonly PassMonthBill[];
}

function lastDayOfMonth(day: Date): number {
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
}

/**
 * The anchor day of the run of months that has a month starting right after `endOfMonth`:
 * the one used by the latest month paid by then. A day that is not on that anchor (its own
 * run's payment was voided) keeps its own day of the month.
 */
function passAnchorAt(endOfMonth: Date, paid: readonly PassPaidMonth[]): number {
  const due = utcDay(endOfMonth);
  const latest = paid
    .filter((month) => utcDay(month.periodEnd).getTime() <= due.getTime())
    .reduce<PassPaidMonth | null>(
      (last, month) => (last && last.periodEnd.getTime() > month.periodEnd.getTime() ? last : month),
      null,
    );
  const onAnchor = latest !== null && Math.min(latest.anchorDay, lastDayOfMonth(due)) === due.getUTCDate();
  return onAnchor ? latest.anchorDay : due.getUTCDate();
}

/**
 * The days a pass bill's own month covers: from its billing period to the anchor day a
 * month later. It reads the billing period and not the due date, which staff can edit.
 */
export function passBillMonth(bill: Pick<PassMonthBill, 'billingPeriod'>, paid: readonly PassPaidMonth[]): PassPeriod {
  const dayBefore = addDays(bill.billingPeriod, -1);
  const anchorDay = passAnchorAt(dayBefore, paid);
  return { periodStart: utcDay(bill.billingPeriod), periodEnd: addCalendarMonth(dayBefore, anchorDay), anchorDay };
}

/** Bills for months after the paid-through date, oldest first. */
export function passBillsAhead(state: Pick<PassBillingState, 'paidUntil' | 'bills'>): PassMonthBill[] {
  const paidThrough = utcDay(state.paidUntil).getTime();
  return state.bills
    .filter((bill) => utcDay(bill.billingPeriod).getTime() > paidThrough)
    .sort((a, b) => a.billingPeriod.getTime() - b.billingPeriod.getTime());
}

/**
 * The months a renewing pass is missing bills for on `today`, oldest first. The month
 * after the paid-through date is billed ahead, as the waiting bill. Every later month is
 * billed once it is due, whether or not the months before it were paid. The search starts
 * after the latest month already billed, so an earlier month someone cancelled is not
 * billed again.
 */
export function passMonthsToRaise(state: PassBillingState, today: Date): PassBillTerms[] {
  const last = utcDay(today).getTime();
  const latest = passBillsAhead(state).at(-1);
  const waiting = passBillTerms(state.paidUntil);
  const months: PassBillTerms[] = latest ? [] : [waiting];
  // A month is due on the last day of the one before it.
  const { periodEnd, anchorDay } = passBillMonth(latest ?? waiting, state.paid);
  let dueDate = periodEnd;
  while (dueDate.getTime() <= last && months.length < MAX_PASS_MONTHS_PER_SYNC) {
    months.push(passBillTerms(dueDate));
    dueDate = addCalendarMonth(dueDate, anchorDay);
  }
  return months;
}

/**
 * The period a payment that settles `bill` buys: the bill's own month, with two exceptions.
 * A lapsed pass with no other month billed ahead starts over on the payment day, as a
 * renewal at the counter does. A bill kept open for a month the counter already sold buys
 * the next month instead, so the money is not taken for the same month twice.
 */
export function settledPassPeriod(bill: PassMonthBill, state: PassBillingState, paymentDay: Date): PassPeriod {
  if (isPaidAtCounter(bill, state.paid)) {
    const anchorDay = passAnchorAt(state.paidUntil, state.paid);
    return renewedPassPeriod({ paidUntil: state.paidUntil, anchorDay }, paymentDay, state.graceDays);
  }
  const ahead = passBillsAhead(state);
  const onlyMonthAhead = ahead.length === 1 && ahead[0].id === bill.id;
  if (onlyMonthAhead && !passCovers(state.paidUntil, state.graceDays, paymentDay)) return firstPassPeriod(paymentDay);
  return passBillMonth(bill, state.paid);
}

/**
 * The open bill for the month a paid period starts in, which is the month it pays for. A
 * renewal that continues the pass pays the month after the paid-through date. One that starts
 * a lapsed pass over pays the month it is bought in, and the months before it stay owed.
 */
export function billForPeriod<T extends PassMonthBill>(
  open: readonly T[],
  period: { periodStart: Date },
  paid: readonly PassPaidMonth[],
): T | null {
  const start = utcDay(period.periodStart).getTime();
  return (
    open.find((bill) => {
      const month = passBillMonth(bill, paid);
      return month.periodStart.getTime() <= start && start <= month.periodEnd.getTime();
    }) ?? null
  );
}

/** True when a counter payment, with no bill, paid the month `bill` is for. */
export function isPaidAtCounter(bill: PassMonthBill, paid: readonly PassPaidMonth[]): boolean {
  return paid.some((month) => month.billId === null && billForPeriod([bill], month, paid) !== null);
}

/** The charge name on a pass bill, so two passes on one lease read apart everywhere a bill is listed. */
export function passBillLabel(plate: string): string {
  return `Parking pass ${plate}`;
}

/** An open pass bill, with whether anything was paid (even if voided) or submitted on it. */
export interface OpenPassMonthBill extends PassMonthBill {
  dueDate: Date;
  hasActivity: boolean;
}

/**
 * Why an open pass bill needs a person to look at it, or null when it is simply owed. A
 * bill is flagged when pass billing would have cancelled it but payments or a submission
 * kept it open: its month starts after the pass ended, a counter renewal paid its month,
 * or auto-renew went off before it was due. A month already due when the pass ended or
 * auto-renew went off is owed, so it is not flagged.
 *
 * `endDay` is the Manila day the pass ended, or null while it is open.
 */
export function passBillReviewReason(
  bill: OpenPassMonthBill,
  pass: { endDay: Date | null; autoRenew: boolean; paid: readonly PassPaidMonth[] },
  today: Date,
): PassBillReviewReason | null {
  if (pass.endDay && utcDay(bill.billingPeriod).getTime() > utcDay(pass.endDay).getTime()) return 'pass-ended';
  if (isPaidAtCounter(bill, pass.paid)) return 'month-covered';
  const waiting = utcDay(bill.dueDate).getTime() > utcDay(today).getTime();
  return !pass.endDay && !pass.autoRenew && bill.hasActivity && waiting ? 'auto-renew-off' : null;
}
