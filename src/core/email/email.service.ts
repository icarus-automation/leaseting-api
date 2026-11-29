import { Logger } from '@nestjs/common';
import { BillType, PaymentMethod, PaymentSource, Prisma } from '@prisma/client';
import { Resend } from 'resend';
import type { CreateEmailOptions, CreateEmailRequestOptions, CreateEmailResponse } from 'resend';

import { env } from '../config/env.config';
import { enqueueSend } from './email-delivery';
import {
  formatDateOnly,
  formatInstant,
  formatPeso,
  orNone,
  orgAddress,
  paymentMethodLabel,
  receiptBillLabel,
  receivedVia,
  supportContact,
} from './email-format';

/** The part of the Resend SDK this service calls. Tests pass a fake. */
export type EmailClient = {
  emails: {
    send(payload: CreateEmailOptions, options?: CreateEmailRequestOptions): Promise<CreateEmailResponse>;
  };
};

type TemplateMessage = {
  alias: string;
  to: string;
  replyTo?: string;
  idempotencyKey: string;
  variables: Record<string, string | number>;
};

type BillForLabel = {
  billingPeriod: Date | null;
  type: BillType;
  chargeName: string | null;
};

export type TenantInviteMail = {
  to: string;
  replyTo: string | null;
  userId: string;
  expiresAt: Date;
  tenantName: string;
  orgName: string;
  propertyName: string | null;
  unitNo: string | null;
  setPasswordUrl: string;
};

export type PasswordResetMail = {
  to: string;
  replyTo: string | null;
  name: string;
  token: string;
  expiresAt: Date;
  resetUrl: string;
};

export type StaffInviteMail = {
  to: string;
  replyTo: string | null;
  /** Invitation id, or the user id when the person already has a membership. */
  invitationId: string;
  expiresAt: Date;
  orgName: string;
  inviterName: string;
  roleLabel: string;
  acceptUrl: string;
};

export type PaymentReceiptMail = {
  to: string;
  replyTo: string | null;
  paymentId: string;
  tenantName: string;
  orgName: string;
  addressLine: string | null;
  city: string | null;
  acknowledgementNo: string;
  amount: Prisma.Decimal | number | string;
  paidOn: Date;
  method: PaymentMethod;
  referenceNo: string | null;
  source: PaymentSource;
  bill: BillForLabel;
  propertyName: string | null;
  unitNo: string | null;
  openBalance: Prisma.Decimal | number | string;
};

export type PaymentProofRejectedMail = {
  to: string;
  replyTo: string | null;
  submissionId: string;
  tenantName: string;
  orgName: string;
  amount: Prisma.Decimal | number | string;
  bill: BillForLabel;
  submittedAt: Date;
  reason: string;
};

export type PaymentVoidedMail = {
  to: string;
  replyTo: string | null;
  paymentId: string;
  tenantName: string;
  orgName: string;
  acknowledgementNo: string;
  amount: Prisma.Decimal | number | string;
  paidOn: Date;
  bill: BillForLabel;
  reason: string;
  openBalance: Prisma.Decimal | number | string;
};

/**
 * Sends the published Resend templates. Without RESEND_API_KEY it logs the
 * alias, recipient, and variables. A failure is logged and never thrown.
 * Inside `deliverAfterCommit`, the send waits until that work resolves.
 */
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(
    private readonly client: EmailClient | null,
    private readonly from: string | undefined,
  ) {}

  tenantInvite(mail: TenantInviteMail): Promise<void> {
    return this.enqueue({
      alias: 'tenant-invite',
      to: mail.to,
      replyTo: mail.replyTo ?? undefined,
      idempotencyKey: `tenant-invite/${mail.userId}/${mail.expiresAt.getTime()}`,
      variables: {
        TENANT_NAME: mail.tenantName,
        ORG_NAME: mail.orgName,
        PROPERTY_NAME: orNone(mail.propertyName),
        UNIT_NO: orNone(mail.unitNo),
        LOGIN_EMAIL: mail.to,
        SET_PASSWORD_URL: mail.setPasswordUrl,
        LINK_EXPIRES: formatInstant(mail.expiresAt),
        APP_DOWNLOAD_URL: env.RESIDENCE_CARE_DOWNLOAD_URL,
        SUPPORT_CONTACT: supportContact(mail.replyTo),
      },
    });
  }

  passwordReset(mail: PasswordResetMail): Promise<void> {
    return this.enqueue({
      alias: 'password-reset',
      to: mail.to,
      replyTo: mail.replyTo ?? undefined,
      idempotencyKey: `password-reset/${mail.token}`,
      variables: {
        NAME: mail.name,
        RESET_URL: mail.resetUrl,
        LINK_EXPIRES: formatInstant(mail.expiresAt),
      },
    });
  }

  staffInvite(mail: StaffInviteMail): Promise<void> {
    return this.enqueue({
      alias: 'staff-invite',
      to: mail.to,
      replyTo: mail.replyTo ?? undefined,
      idempotencyKey: `staff-invite/${mail.invitationId}/${mail.expiresAt.getTime()}`,
      variables: {
        ORG_NAME: mail.orgName,
        INVITER_NAME: mail.inviterName,
        ROLE_LABEL: mail.roleLabel,
        ACCEPT_URL: mail.acceptUrl,
        LINK_EXPIRES: formatInstant(mail.expiresAt),
      },
    });
  }

  paymentReceipt(mail: PaymentReceiptMail): Promise<void> {
    return this.enqueue({
      alias: 'payment-receipt',
      to: mail.to,
      replyTo: mail.replyTo ?? undefined,
      idempotencyKey: `payment-receipt/${mail.paymentId}`,
      variables: {
        TENANT_NAME: mail.tenantName,
        ORG_NAME: mail.orgName,
        ORG_ADDRESS: orgAddress(mail.addressLine, mail.city),
        ACK_NO: mail.acknowledgementNo,
        AMOUNT: formatPeso(mail.amount),
        PAID_ON: formatDateOnly(mail.paidOn),
        METHOD: paymentMethodLabel(mail.method),
        REFERENCE_NO: orNone(mail.referenceNo),
        RECEIVED_VIA: receivedVia(mail.source),
        BILL_LABEL: receiptBillLabel(mail.bill),
        PROPERTY_NAME: orNone(mail.propertyName),
        UNIT_NO: orNone(mail.unitNo),
        TOTAL_OPEN_BALANCE: formatPeso(mail.openBalance),
        APP_DOWNLOAD_URL: env.RESIDENCE_CARE_DOWNLOAD_URL,
      },
    });
  }

  paymentProofRejected(mail: PaymentProofRejectedMail): Promise<void> {
    return this.enqueue({
      alias: 'payment-proof-rejected',
      to: mail.to,
      replyTo: mail.replyTo ?? undefined,
      idempotencyKey: `payment-proof-rejected/${mail.submissionId}`,
      variables: {
        TENANT_NAME: mail.tenantName,
        ORG_NAME: mail.orgName,
        AMOUNT: formatPeso(mail.amount),
        BILL_LABEL: receiptBillLabel(mail.bill),
        SUBMITTED_ON: formatInstant(mail.submittedAt),
        REASON: mail.reason,
        APP_DOWNLOAD_URL: env.RESIDENCE_CARE_DOWNLOAD_URL,
        SUPPORT_CONTACT: supportContact(mail.replyTo),
      },
    });
  }

  paymentVoided(mail: PaymentVoidedMail): Promise<void> {
    return this.enqueue({
      alias: 'payment-voided',
      to: mail.to,
      replyTo: mail.replyTo ?? undefined,
      idempotencyKey: `payment-voided/${mail.paymentId}`,
      variables: {
        TENANT_NAME: mail.tenantName,
        ORG_NAME: mail.orgName,
        ACK_NO: mail.acknowledgementNo,
        AMOUNT: formatPeso(mail.amount),
        PAID_ON: formatDateOnly(mail.paidOn),
        BILL_LABEL: receiptBillLabel(mail.bill),
        REASON: mail.reason,
        TOTAL_OPEN_BALANCE: formatPeso(mail.openBalance),
        SUPPORT_CONTACT: supportContact(mail.replyTo),
      },
    });
  }

  private enqueue(message: TemplateMessage): Promise<void> {
    const send = () => this.dispatch(message);
    if (enqueueSend(send)) return Promise.resolve();
    return send();
  }

  private async dispatch(message: TemplateMessage): Promise<void> {
    try {
      if (!this.client || !this.from) {
        this.logger.warn(
          `RESEND_API_KEY is not set, so ${message.alias} to ${message.to} was logged, not sent: ${JSON.stringify(message.variables)}`,
        );
        return;
      }

      const payload: CreateEmailOptions = {
        from: this.from,
        to: message.to,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        template: { id: message.alias, variables: message.variables },
      };
      const { data, error } = await this.client.emails.send(payload, { idempotencyKey: message.idempotencyKey });
      if (error) throw new Error(`${error.name}: ${error.message}`);
      this.logger.log(`Sent ${message.alias} to ${message.to} through Resend (id ${data?.id ?? 'unknown'})`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`Resend did not send ${message.alias} to ${message.to}: ${reason}`);
    }
  }
}

/** Better Auth hooks run outside Nest, so they share this instance. */
export const emailService = new EmailService(
  env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null,
  env.EMAIL_FROM,
);
