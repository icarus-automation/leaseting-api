import { BillType, PaymentMethod, PaymentSource } from '@prisma/client';
import { Prisma } from '@prisma/client';

import { MANILA_OFFSET_MS } from '../../common/utils/date.util';
import { BILL_TYPE_LABELS } from '../../modules/bills/bill-type-labels.const';
import { PAYMENT_METHOD_LABELS } from '../../modules/bills/payment-method-labels.const';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = [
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
];

/** Manila calendar year of an instant. Date-only columns are not instants. */
export function manilaCalendarYear(at: Date): number {
  return Number(new Date(at.getTime() + MANILA_OFFSET_MS).toISOString().slice(0, 4));
}

/** An instant on the Manila clock, e.g. "Dec 7, 2026, 3:00 PM". */
export function formatInstant(at: Date): string {
  const manila = new Date(at.getTime() + MANILA_OFFSET_MS);
  let hour = manila.getUTCHours();
  const minute = String(manila.getUTCMinutes()).padStart(2, '0');
  const suffix = hour >= 12 ? 'PM' : 'AM';
  hour %= 12;
  if (hour === 0) hour = 12;
  return `${SHORT_MONTHS[manila.getUTCMonth()]} ${manila.getUTCDate()}, ${manila.getUTCFullYear()}, ${hour}:${minute} ${suffix}`;
}

/**
 * A `@db.Date` value, e.g. "Dec 7, 2026". Those columns come back as UTC
 * midnight, so the UTC calendar date is the date that was stored.
 */
export function formatDateOnly(date: Date): string {
  return `${SHORT_MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

/** "December 2026" from a date-only billing period. */
export function formatMonthYear(date: Date): string {
  return `${FULL_MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** "₱12,500.00". Zero is "₱0.00". */
export function formatPeso(amount: Prisma.Decimal | number | string): string {
  const value = new Prisma.Decimal(amount);
  const [whole, fraction] = value.abs().toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${value.isNeg() ? '-' : ''}₱${grouped}.${fraction}`;
}

/** Empty optional text is the word None. */
export function orNone(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : 'None';
}

/** addressLine and city. None when both are empty. */
export function orgAddress(addressLine: string | null | undefined, city: string | null | undefined): string {
  const parts = [addressLine?.trim(), city?.trim()].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(', ') : 'None';
}

/** The org contact email, or the words a tenant can act on when it is unset. */
export function supportContact(contactEmail: string | null | undefined): string {
  const trimmed = contactEmail?.trim();
  return trimmed ? trimmed : 'your property office';
}

/**
 * The one bill a payment covers. A billing period prefixes the month and year.
 * A charge name replaces the type label. Both are lowercased.
 */
export function receiptBillLabel(bill: {
  billingPeriod: Date | null;
  type: BillType;
  chargeName: string | null;
}): string {
  const kind = (bill.chargeName ?? BILL_TYPE_LABELS[bill.type]).toLowerCase();
  if (!bill.billingPeriod) return kind;
  return `${formatMonthYear(bill.billingPeriod)} ${kind}`;
}

export function paymentMethodLabel(method: PaymentMethod): string {
  return PAYMENT_METHOD_LABELS[method];
}

/** Residence Care when the tenant submitted proof. Office for staff and move-in. */
export function receivedVia(source: PaymentSource): string {
  return source === PaymentSource.SUBMISSION ? 'Residence Care' : 'Office';
}
