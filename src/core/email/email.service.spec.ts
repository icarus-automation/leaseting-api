import { Logger } from '@nestjs/common';
import { BillType, PaymentMethod, PaymentSource, Prisma } from '@prisma/client';

import { deliverAfterCommit } from './email-delivery';
import { EmailClient, EmailService } from './email.service';

const FROM = 'Leaseting <no-reply@mail.leaseting.com>';
const MANILA_AFTERNOON = new Date('2026-12-07T07:00:00.000Z');
const DATE_ONLY = new Date('2026-12-07T00:00:00.000Z');

type TemplatePayload = {
  from: string;
  to: string;
  replyTo?: string;
  template: { id: string; variables: Record<string, string | number> };
};
type SendOptions = { idempotencyKey: string };
type SendResult = { data: { id: string } | null; error: { name: string; message: string } | null };

function mockSend(result: SendResult = { data: { id: 'email-1' }, error: null }) {
  return jest.fn<Promise<SendResult>, [TemplatePayload, SendOptions]>().mockResolvedValue(result);
}

function clientOf(send: ReturnType<typeof mockSend>): EmailClient {
  return { emails: { send } };
}

describe('EmailService', () => {
  let warn: jest.SpyInstance<void, [message: unknown, ...rest: unknown[]]>;
  let error: jest.SpyInstance<void, [message: unknown, ...rest: unknown[]]>;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('fills every tenant-invite variable, and omits replyTo when the office has no contact email', async () => {
    const send = mockSend();
    const email = new EmailService(clientOf(send), FROM);

    await email.tenantInvite({
      to: 'ada@example.com',
      replyTo: null,
      userId: 'user-1',
      expiresAt: MANILA_AFTERNOON,
      tenantName: 'Ada Lovelace',
      orgName: 'Brickstone',
      propertyName: null,
      unitNo: '',
      setPasswordUrl: 'http://localhost:4200/set-password?token=abc',
    });

    expect(send).toHaveBeenCalledWith(
      {
        from: FROM,
        to: 'ada@example.com',
        template: {
          id: 'tenant-invite',
          variables: {
            TENANT_NAME: 'Ada Lovelace',
            ORG_NAME: 'Brickstone',
            PROPERTY_NAME: 'None',
            UNIT_NO: 'None',
            LOGIN_EMAIL: 'ada@example.com',
            SET_PASSWORD_URL: 'http://localhost:4200/set-password?token=abc',
            LINK_EXPIRES: 'Dec 7, 2026, 3:00 PM',
            APP_DOWNLOAD_URL: 'https://docs.leaseting.com/residence-care',
            SUPPORT_CONTACT: 'your property office',
          },
        },
      },
      { idempotencyKey: `tenant-invite/user-1/${MANILA_AFTERNOON.getTime()}` },
    );
    expect(send.mock.calls[0][0]).not.toHaveProperty('replyTo');
  });

  it('sets replyTo from the organization contact email on a tenant invite', async () => {
    const send = mockSend();
    await new EmailService(clientOf(send), FROM).tenantInvite({
      to: 'ada@example.com',
      replyTo: 'office@brickstone.test',
      userId: 'user-1',
      expiresAt: MANILA_AFTERNOON,
      tenantName: 'Ada',
      orgName: 'Brickstone',
      propertyName: 'Brickstone',
      unitNo: '102',
      setPasswordUrl: 'http://localhost:4200/set-password?token=abc',
    });

    expect(send.mock.calls[0][0]).toMatchObject({ replyTo: 'office@brickstone.test' });
    expect(send.mock.calls[0][0].template.variables.SUPPORT_CONTACT).toBe('office@brickstone.test');
  });

  it('formats a password reset and leaves replyTo off when the user has no organization contact', async () => {
    const send = mockSend();
    await new EmailService(clientOf(send), FROM).passwordReset({
      to: 'ada@example.com',
      replyTo: null,
      name: 'Ada',
      token: 'reset-token',
      expiresAt: MANILA_AFTERNOON,
      resetUrl: 'http://localhost:4200/reset-password?token=reset-token',
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        template: {
          id: 'password-reset',
          variables: {
            NAME: 'Ada',
            RESET_URL: 'http://localhost:4200/reset-password?token=reset-token',
            LINK_EXPIRES: 'Dec 7, 2026, 3:00 PM',
          },
        },
      }),
      { idempotencyKey: 'password-reset/reset-token' },
    );
    expect(send.mock.calls[0][0]).not.toHaveProperty('replyTo');
  });

  it('sets replyTo on a password reset when the user belongs to an organization with a contact email', async () => {
    const send = mockSend();
    await new EmailService(clientOf(send), FROM).passwordReset({
      to: 'ada@example.com',
      replyTo: 'office@brickstone.test',
      name: 'Ada',
      token: 'reset-token',
      expiresAt: MANILA_AFTERNOON,
      resetUrl: 'http://localhost:4200/reset-password?token=reset-token',
    });

    expect(send.mock.calls[0][0].replyTo).toBe('office@brickstone.test');
  });

  it('fills a staff invite, including replyTo when the organization has a contact email', async () => {
    const send = mockSend();
    await new EmailService(clientOf(send), FROM).staffInvite({
      to: 'new.hire@example.com',
      replyTo: 'office@brickstone.test',
      invitationId: 'inv-1',
      expiresAt: MANILA_AFTERNOON,
      orgName: 'Brickstone',
      inviterName: 'Olive Owner',
      roleLabel: 'Admin',
      acceptUrl: 'http://localhost:4200/accept-invite?token=abc',
    });

    expect(send.mock.calls[0][0]).toMatchObject({
      replyTo: 'office@brickstone.test',
      template: {
        id: 'staff-invite',
        variables: {
          ORG_NAME: 'Brickstone',
          INVITER_NAME: 'Olive Owner',
          ROLE_LABEL: 'Admin',
          ACCEPT_URL: 'http://localhost:4200/accept-invite?token=abc',
          LINK_EXPIRES: 'Dec 7, 2026, 3:00 PM',
        },
      },
    });
    expect(send.mock.calls[0][1]).toEqual({ idempotencyKey: `staff-invite/inv-1/${MANILA_AFTERNOON.getTime()}` });
  });

  it('formats a payment receipt with money, a date-only paid date, None, and Residence Care', async () => {
    const send = mockSend();
    await new EmailService(clientOf(send), FROM).paymentReceipt({
      to: 'ada@example.com',
      replyTo: 'office@brickstone.test',
      paymentId: 'pay-1',
      tenantName: 'Ada Lovelace',
      orgName: 'Brickstone',
      addressLine: '624 Quezon Ave.',
      city: 'Quezon City',
      acknowledgementNo: 'AR-2026-000123',
      amount: new Prisma.Decimal('12500'),
      paidOn: DATE_ONLY,
      method: PaymentMethod.CASH,
      referenceNo: null,
      source: PaymentSource.SUBMISSION,
      bill: { billingPeriod: new Date('2026-12-01T00:00:00.000Z'), type: BillType.RENT, chargeName: null },
      propertyName: 'Brickstone',
      unitNo: '102',
      openBalance: 0,
    });

    expect(send.mock.calls[0][0].template.variables).toEqual({
      TENANT_NAME: 'Ada Lovelace',
      ORG_NAME: 'Brickstone',
      ORG_ADDRESS: '624 Quezon Ave., Quezon City',
      ACK_NO: 'AR-2026-000123',
      AMOUNT: '₱12,500.00',
      PAID_ON: 'Dec 7, 2026',
      METHOD: 'Cash',
      REFERENCE_NO: 'None',
      RECEIVED_VIA: 'Residence Care',
      BILL_LABEL: 'December 2026 rent',
      PROPERTY_NAME: 'Brickstone',
      UNIT_NO: '102',
      TOTAL_OPEN_BALANCE: '₱0.00',
      APP_DOWNLOAD_URL: 'https://docs.leaseting.com/residence-care',
    });
    expect(send.mock.calls[0][1]).toEqual({ idempotencyKey: 'payment-receipt/pay-1' });
  });

  it('labels an office payment and a charge without a billing period', async () => {
    const send = mockSend();
    await new EmailService(clientOf(send), FROM).paymentReceipt({
      to: 'ada@example.com',
      replyTo: null,
      paymentId: 'pay-2',
      tenantName: 'Ada',
      orgName: 'Brickstone',
      addressLine: null,
      city: null,
      acknowledgementNo: 'AR-2026-000124',
      amount: '500.5',
      paidOn: DATE_ONLY,
      method: PaymentMethod.CHECK,
      referenceNo: 'CHK-1',
      source: PaymentSource.STAFF,
      bill: { billingPeriod: null, type: BillType.OTHER, chargeName: 'Key Deposit' },
      propertyName: null,
      unitNo: null,
      openBalance: new Prisma.Decimal('0'),
    });

    const variables = send.mock.calls[0][0].template.variables;
    expect(variables.ORG_ADDRESS).toBe('None');
    expect(variables.RECEIVED_VIA).toBe('Office');
    expect(variables.METHOD).toBe('Check');
    expect(variables.BILL_LABEL).toBe('key deposit');
    expect(variables.AMOUNT).toBe('₱500.50');
    expect(variables.PROPERTY_NAME).toBe('None');
    expect(send.mock.calls[0][0]).not.toHaveProperty('replyTo');
  });

  it('fills a rejected proof and a voided payment', async () => {
    const send = mockSend();
    const email = new EmailService(clientOf(send), FROM);

    await email.paymentProofRejected({
      to: 'ada@example.com',
      replyTo: null,
      submissionId: 'sub-1',
      tenantName: 'Ada',
      orgName: 'Brickstone',
      amount: 100,
      bill: { billingPeriod: null, type: BillType.RENT, chargeName: null },
      submittedAt: MANILA_AFTERNOON,
      reason: 'Blurry photo',
    });
    await email.paymentVoided({
      to: 'ada@example.com',
      replyTo: 'office@brickstone.test',
      paymentId: 'pay-1',
      tenantName: 'Ada',
      orgName: 'Brickstone',
      acknowledgementNo: 'AR-2026-000123',
      amount: 100,
      paidOn: DATE_ONLY,
      bill: { billingPeriod: null, type: BillType.WATER, chargeName: null },
      reason: 'Recorded on the wrong bill',
      openBalance: 100,
    });

    expect(send.mock.calls[0][0].template).toMatchObject({
      id: 'payment-proof-rejected',
      variables: {
        AMOUNT: '₱100.00',
        BILL_LABEL: 'rent',
        SUBMITTED_ON: 'Dec 7, 2026, 3:00 PM',
        REASON: 'Blurry photo',
        SUPPORT_CONTACT: 'your property office',
      },
    });
    expect(send.mock.calls[0][0]).not.toHaveProperty('replyTo');
    expect(send.mock.calls[0][1].idempotencyKey).toBe('payment-proof-rejected/sub-1');
    expect(send.mock.calls[1][0].template.variables).toMatchObject({
      ACK_NO: 'AR-2026-000123',
      PAID_ON: 'Dec 7, 2026',
      BILL_LABEL: 'water',
      TOTAL_OPEN_BALANCE: '₱100.00',
      SUPPORT_CONTACT: 'office@brickstone.test',
    });
    expect(send.mock.calls[1][0].replyTo).toBe('office@brickstone.test');
    expect(send.mock.calls[1][1].idempotencyKey).toBe('payment-voided/pay-1');
  });

  it('logs the alias, recipient, and variables without a Resend key, and does not throw', async () => {
    const email = new EmailService(null, undefined);

    await expect(
      email.staffInvite({
        to: 'new.hire@example.com',
        replyTo: null,
        invitationId: 'inv-1',
        expiresAt: MANILA_AFTERNOON,
        orgName: 'Brickstone',
        inviterName: 'Olive',
        roleLabel: 'Admin',
        acceptUrl: 'http://localhost:4200/accept-invite?token=abc',
      }),
    ).resolves.toBeUndefined();

    const logged = String(warn.mock.calls.at(-1)?.[0]);
    expect(logged).toContain('staff-invite');
    expect(logged).toContain('new.hire@example.com');
    expect(logged).toContain('Olive');
  });

  it('logs a Resend error and still resolves', async () => {
    const send = mockSend({ data: null, error: { name: 'validation_error', message: 'Domain not verified' } });

    await expect(
      new EmailService(clientOf(send), FROM).passwordReset({
        to: 'ada@example.com',
        replyTo: null,
        name: 'Ada',
        token: 'tok',
        expiresAt: MANILA_AFTERNOON,
        resetUrl: 'http://localhost:4200/reset-password?token=tok',
      }),
    ).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledWith(expect.stringContaining('Domain not verified'));
  });

  it('skips a queued send when the work throws, and sends it when the work resolves', async () => {
    const send = mockSend();
    const email = new EmailService(clientOf(send), FROM);
    const mail = {
      to: 'ada@example.com',
      replyTo: null as string | null,
      name: 'Ada',
      token: 'tok',
      expiresAt: MANILA_AFTERNOON,
      resetUrl: 'http://localhost:4200/reset-password?token=tok',
    };

    await expect(
      deliverAfterCommit(async () => {
        await email.passwordReset(mail);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(send).not.toHaveBeenCalled();

    await deliverAfterCommit(() => email.passwordReset({ ...mail, token: 'tok-2', resetUrl: 'http://localhost:4200/reset-password?token=tok-2' }));

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].idempotencyKey).toBe('password-reset/tok-2');
  });
});
