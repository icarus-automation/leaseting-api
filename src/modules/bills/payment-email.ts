import { Logger } from '@nestjs/common';
import { BillStatus, PaymentMethod, PaymentSource, Prisma } from '@prisma/client';

import { emailService } from '../../core/email/email.service';
import { CONFIRMED_PAYMENT_WHERE } from './confirmed-payment.const';

const logger = new Logger('PaymentEmail');

const ORG_EMAIL_SELECT = {
  name: true,
  addressLine: true,
  city: true,
  contactEmail: true,
} as const;

const BILL_EMAIL_SELECT = {
  type: true,
  chargeName: true,
  billingPeriod: true,
  residentId: true,
  resident: { select: { firstName: true, lastName: true, email: true } },
  lease: { select: { unit: { select: { unitNo: true, property: { select: { name: true } } } } } },
  ownership: { select: { unit: { select: { unitNo: true, property: { select: { name: true } } } } } },
} satisfies Prisma.BillSelect;

type ReceiptPayment = {
  id: string;
  billId: string;
  amount: Prisma.Decimal;
  paidOn: Date;
  method: PaymentMethod;
  referenceNo: string | null;
  source: PaymentSource;
  acknowledgementNo: string;
};

/** Confirmed payments still open on the resident's unpaid bills, after this change. */
export async function residentOpenBalance(tx: Prisma.TransactionClient, residentId: string): Promise<Prisma.Decimal> {
  const bills = await tx.bill.findMany({
    where: { residentId, status: BillStatus.UNPAID },
    select: {
      amount: true,
      payments: { where: CONFIRMED_PAYMENT_WHERE, select: { amount: true } },
    },
  });
  return bills.reduce((total, bill) => {
    const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
    const remaining = bill.amount.minus(paid);
    return total.plus(remaining.gt(0) ? remaining : 0);
  }, new Prisma.Decimal(0));
}

/** One acknowledgement receipt. Skips a resident who has no email. */
export async function emailPaymentReceipt(
  tx: Prisma.TransactionClient,
  organizationId: string,
  payment: ReceiptPayment,
): Promise<void> {
  const context = await loadBillMail(tx, organizationId, payment.billId);
  if (!context) return;
  const openBalance = await residentOpenBalance(tx, context.bill.residentId);
  await emailService.paymentReceipt({
    to: context.email,
    replyTo: context.org.contactEmail,
    paymentId: payment.id,
    tenantName: context.tenantName,
    orgName: context.org.name,
    addressLine: context.org.addressLine,
    city: context.org.city,
    acknowledgementNo: payment.acknowledgementNo,
    amount: payment.amount,
    paidOn: payment.paidOn,
    method: payment.method,
    referenceNo: payment.referenceNo,
    source: payment.source,
    bill: context.bill,
    propertyName: context.propertyName,
    unitNo: context.unitNo,
    openBalance,
  });
}

export async function emailPaymentProofRejected(
  tx: Prisma.TransactionClient,
  organizationId: string,
  submission: {
    id: string;
    billId: string;
    amount: Prisma.Decimal;
    createdAt: Date;
    rejectionReason: string;
  },
): Promise<void> {
  const context = await loadBillMail(tx, organizationId, submission.billId);
  if (!context) return;
  await emailService.paymentProofRejected({
    to: context.email,
    replyTo: context.org.contactEmail,
    submissionId: submission.id,
    tenantName: context.tenantName,
    orgName: context.org.name,
    amount: submission.amount,
    bill: context.bill,
    submittedAt: submission.createdAt,
    reason: submission.rejectionReason,
  });
}

export async function emailPaymentVoided(
  tx: Prisma.TransactionClient,
  organizationId: string,
  payment: {
    id: string;
    billId: string;
    amount: Prisma.Decimal;
    paidOn: Date;
    acknowledgementNo: string;
    voidReason: string;
  },
): Promise<void> {
  const context = await loadBillMail(tx, organizationId, payment.billId);
  if (!context) return;
  const openBalance = await residentOpenBalance(tx, context.bill.residentId);
  await emailService.paymentVoided({
    to: context.email,
    replyTo: context.org.contactEmail,
    paymentId: payment.id,
    tenantName: context.tenantName,
    orgName: context.org.name,
    acknowledgementNo: payment.acknowledgementNo,
    amount: payment.amount,
    paidOn: payment.paidOn,
    bill: context.bill,
    reason: payment.voidReason,
    openBalance,
  });
}

async function loadBillMail(tx: Prisma.TransactionClient, organizationId: string, billId: string) {
  const [bill, org] = await Promise.all([
    tx.bill.findFirst({ where: { id: billId }, select: BILL_EMAIL_SELECT }),
    tx.organization.findUnique({ where: { id: organizationId }, select: ORG_EMAIL_SELECT }),
  ]);
  const email = bill?.resident?.email?.trim();
  if (!bill || !org || !email) {
    logger.warn(`No acknowledgement email for bill ${billId}: the tenant or organization could not be addressed`);
    return null;
  }
  const unit = bill.lease?.unit ?? bill.ownership?.unit ?? null;
  return {
    bill,
    org,
    email,
    tenantName: `${bill.resident.firstName} ${bill.resident.lastName}`.trim(),
    propertyName: unit?.property.name ?? null,
    unitNo: unit?.unitNo ?? null,
  };
}
