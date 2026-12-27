import { Prisma } from '@prisma/client';

import { formatMonthYear } from '../../../core/email/email-format';
import { billSourceUnitSelect } from '../../bills/bill-source';
import { billLabel } from '../../bills/bill-type-labels.const';

/** What a payment's acknowledgement receipt shows around the payment itself. */
export interface PortalPaymentReceipt {
  organization: {
    name: string;
    logo: string | null;
    addressLine: string | null;
    city: string | null;
    contactEmail: string | null;
    contactPhone: string | null;
  };
  receivedFrom: string;
  /** The charge and its month: "Rent · December 2026". */
  paidFor: string;
  propertyName: string | null;
  unitNo: string | null;
}

export const RECEIPT_ORGANIZATION_SELECT = {
  name: true,
  logo: true,
  addressLine: true,
  city: true,
  contactEmail: true,
  contactPhone: true,
} satisfies Prisma.OrganizationSelect;

export const RECEIPT_BILL_SELECT = {
  id: true,
  type: true,
  chargeName: true,
  isDeposit: true,
  billingPeriod: true,
  resident: { select: { firstName: true, lastName: true } },
  ...billSourceUnitSelect({ unitNo: true, property: { select: { name: true } } }),
} satisfies Prisma.BillSelect;

type ReceiptOrganization = Prisma.OrganizationGetPayload<{ select: typeof RECEIPT_ORGANIZATION_SELECT }>;
type ReceiptBill = Prisma.BillGetPayload<{ select: typeof RECEIPT_BILL_SELECT }>;

export function toPaymentReceipt(organization: ReceiptOrganization, bill: ReceiptBill): PortalPaymentReceipt {
  const unit = bill.lease?.unit ?? bill.ownership?.unit ?? null;
  const label = billLabel(bill);
  return {
    organization,
    receivedFrom: `${bill.resident.firstName} ${bill.resident.lastName}`.trim(),
    paidFor: bill.billingPeriod ? `${label} · ${formatMonthYear(bill.billingPeriod)}` : label,
    propertyName: unit?.property.name ?? null,
    unitNo: unit?.unitNo ?? null,
  };
}
