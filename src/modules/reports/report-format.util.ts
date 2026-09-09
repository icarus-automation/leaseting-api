import { BillType, PaymentMethod } from '@prisma/client';

import { BILL_TYPE_LABELS } from '../../common/constants/bill-type-labels.const';
import { PAYMENT_METHOD_LABELS } from '../../common/constants/payment-method-labels.const';
import { MANILA_OFFSET_MS } from '../../common/utils/date.util';

/**
 * Presentation helpers every report shares: how a date, a name, a unit, and a
 * line's description are rendered. They live here rather than inside one
 * report so two reports naming the same bill can never disagree about it —
 * a manager cross-checking an aging row against a revenue row is doing the
 * thing this product exists for, and it only works if the labels match.
 */

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/**
 * yyyy-MM-dd from a `@db.Date` column.
 *
 * Those arrive as UTC midnight; formatting through anything local-time shifts
 * them a day west of UTC, which would silently move rows across the window
 * boundary of the very report they're being filtered into.
 */
export function toDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** "November 2026" from a billing-period date, UTC-safe. */
export function billingPeriodLabel(period: Date): string {
  return `${MONTH_NAMES[period.getUTCMonth()]} ${period.getUTCFullYear()}`;
}

/**
 * What the line is *for*. The manager's own note wins when there is one,
 * since it is the only text written by a human who knew the context.
 */
export function billMemo(type: BillType, billingPeriod: Date | null, notes: string | null): string {
  const trimmed = notes?.trim();
  if (trimmed) return trimmed;
  const label = BILL_TYPE_LABELS[type];
  return billingPeriod ? `${label} · ${billingPeriodLabel(billingPeriod)}` : label;
}

/** Same rule for a payment, falling back to the bill it settles. */
export function paymentMemo(
  notes: string | null,
  billType: BillType,
  billingPeriod: Date | null,
): string {
  const trimmed = notes?.trim();
  if (trimmed) return trimmed;
  return `Payment for ${billMemo(billType, billingPeriod, null)}`;
}

export function billTypeLabel(type: BillType): string {
  return BILL_TYPE_LABELS[type];
}

export function paymentMethodLabel(method: PaymentMethod): string {
  return PAYMENT_METHOD_LABELS[method];
}

export function unitLabel(unitNo: string, propertyName: string): string {
  return `Unit ${unitNo} · ${propertyName}`;
}

export function fullName(tenant: { firstName: string; lastName: string }): string {
  return `${tenant.firstName} ${tenant.lastName}`;
}

/**
 * "9 Sep 06:00" on the Manila clock, for labelling a row by the instant it
 * happened rather than the day it fell on.
 *
 * Gate reporting needs the time of day and the bill reports do not: two tills
 * on the same terminal on the same date are told apart by when each opened,
 * and a date alone renders them identically.
 */
export function manilaTimestampLabel(at: Date): string {
  const manila = new Date(at.getTime() + MANILA_OFFSET_MS);
  const month = MONTH_NAMES[manila.getUTCMonth()].slice(0, 3);
  const hours = String(manila.getUTCHours()).padStart(2, '0');
  const minutes = String(manila.getUTCMinutes()).padStart(2, '0');
  return `${manila.getUTCDate()} ${month} ${hours}:${minutes}`;
}
