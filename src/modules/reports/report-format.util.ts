import { BillType, PaymentMethod } from '@prisma/client';

import { BILL_TYPE_LABELS } from '../bills/bill-type-labels.const';
import { PAYMENT_METHOD_LABELS } from '../bills/payment-method-labels.const';
import { MANILA_OFFSET_MS } from '../../common/utils/date.util';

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

export function toDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function billingPeriodLabel(period: Date): string {
  return `${MONTH_NAMES[period.getUTCMonth()]} ${period.getUTCFullYear()}`;
}

export function billMemo(type: BillType, billingPeriod: Date | null, notes: string | null): string {
  const trimmed = notes?.trim();
  if (trimmed) return trimmed;
  const label = BILL_TYPE_LABELS[type];
  return billingPeriod ? `${label} · ${billingPeriodLabel(billingPeriod)}` : label;
}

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

/** The method with the destination an online payment went to, such as "Online · GCash Main". */
export function paymentMethodWithDestination(method: PaymentMethod, destinationName: string | null | undefined): string {
  const label = paymentMethodLabel(method);
  return destinationName ? `${label} · ${destinationName}` : label;
}

export function unitLabel(unitNo: string, propertyName: string): string {
  return `Unit ${unitNo} · ${propertyName}`;
}

export function fullName(resident: { firstName: string; lastName: string }): string {
  return `${resident.firstName} ${resident.lastName}`;
}

export function manilaTimestampLabel(at: Date): string {
  const manila = new Date(at.getTime() + MANILA_OFFSET_MS);
  const month = MONTH_NAMES[manila.getUTCMonth()].slice(0, 3);
  const hours = String(manila.getUTCHours()).padStart(2, '0');
  const minutes = String(manila.getUTCMinutes()).padStart(2, '0');
  return `${manila.getUTCDate()} ${month} ${hours}:${minutes}`;
}
