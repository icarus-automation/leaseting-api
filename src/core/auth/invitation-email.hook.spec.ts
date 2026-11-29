import { Logger } from '@nestjs/common';

import { EmailService } from '../email/email.service';
import { createInvitationEmailSender } from './invitation-email.hook';
import { isInvitationTokenValid } from './invitation-token';

const FROM = 'Leaseting <no-reply@mail.leaseting.com>';
const invitation = {
  id: '0b6a7f3e-9d3c-4c1e-8f57-2b8f1d0c9a11',
  role: 'admin',
  expiresAt: new Date('2026-11-06T09:00:00.000Z'),
};

const invitationEmail = {
  email: 'new.hire@example.com',
  organization: { name: 'Brickstone Realty', contactEmail: 'office@brickstone.test' },
  invitation,
  inviter: { user: { name: 'Olive Owner' } },
};

describe('invitation email', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('sends the staff-invite template with a signed accept link and the office reply-to', async () => {
    const send = jest
      .fn<
        Promise<{ data: { id: string } | null; error: null }>,
        [{ replyTo?: string; template: { variables: Record<string, string> } }, { idempotencyKey: string }]
      >()
      .mockResolvedValue({ data: { id: 'email-1' }, error: null });

    await createInvitationEmailSender(new EmailService({ emails: { send } }, FROM))(invitationEmail);

    expect(send).toHaveBeenCalledTimes(1);
    const [payload, options] = send.mock.calls[0];
    expect(payload).toMatchObject({
      from: FROM,
      to: 'new.hire@example.com',
      replyTo: 'office@brickstone.test',
      template: {
        id: 'staff-invite',
        variables: expect.objectContaining({
          ORG_NAME: 'Brickstone Realty',
          INVITER_NAME: 'Olive Owner',
          ROLE_LABEL: 'Admin',
        }) as object,
      },
    });
    const acceptUrl = payload.template.variables.ACCEPT_URL;
    const token = new URL(acceptUrl).searchParams.get('token');
    expect(token).toEqual(expect.any(String));
    if (!token) throw new Error('missing token');
    expect(isInvitationTokenValid(token, invitation)).toBe(true);
    expect(options.idempotencyKey).toBe(`staff-invite/${invitation.id}/${invitation.expiresAt.getTime()}`);
  });

  it('omits replyTo when the organization has no contact email', async () => {
    const send = jest
      .fn<Promise<{ data: { id: string }; error: null }>, [{ replyTo?: string }]>()
      .mockResolvedValue({ data: { id: 'email-1' }, error: null });
    await createInvitationEmailSender(new EmailService({ emails: { send } }, FROM))({
      ...invitationEmail,
      organization: { name: 'Brickstone Realty', contactEmail: null },
    });

    expect(send.mock.calls[0][0]).not.toHaveProperty('replyTo');
  });

  it('does not throw when Resend refuses, so the invitation is not rolled back', async () => {
    const send = jest.fn().mockResolvedValue({
      data: null,
      error: { name: 'validation_error', message: 'Domain not verified', statusCode: 403 },
    });

    await expect(
      createInvitationEmailSender(new EmailService({ emails: { send } }, FROM))(invitationEmail),
    ).resolves.toBeUndefined();
  });
});
