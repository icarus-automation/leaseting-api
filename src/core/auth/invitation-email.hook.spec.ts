import { Logger, ServiceUnavailableException } from '@nestjs/common';

import { EmailClient, EmailService } from '../email/email.service';
import { createInvitationEmailSender, surfaceInvitationEmailFailure } from './invitation-email.hook';
import { isInvitationTokenValid } from './invitation-token';

// React Email's render loads react-dom/server through a dynamic import, which
// jest's CommonJS runtime cannot run. React renders the same template here.
jest.mock('@react-email/components', () => ({
  ...jest.requireActual<typeof import('@react-email/components')>('@react-email/components'),
  render: (element: React.ReactElement) =>
    Promise.resolve(jest.requireActual<typeof import('react-dom/server')>('react-dom/server').renderToStaticMarkup(element)),
}));

/** What EmailService hands Resend. */
interface SentEmail {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
}

const FROM = 'Leaseting <no-reply@leaseting.com>';

const invitation = { id: '0b6a7f3e-9d3c-4c1e-8f57-2b8f1d0c9a11', role: 'admin', expiresAt: new Date('2026-11-06T09:00:00.000Z') };

const invitationEmail = {
  email: 'new.hire@example.com',
  organization: { name: 'Brickstone Realty' },
  invitation,
  inviter: { user: { name: 'Olive Owner' } },
};

const acceptLinkIn = (body: string) => {
  const match = body.match(/http:\/\/localhost:4200\/accept-invite\?token=([^\s"<&]+)/);
  return match ? decodeURIComponent(match[1]) : null;
};

describe('invitation email', () => {
  let warn: jest.SpyInstance<void, [message: unknown, ...rest: unknown[]]>;
  let error: jest.SpyInstance<void, [message: unknown, ...rest: unknown[]]>;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('with RESEND_API_KEY set', () => {
    const resendWith = (result: Awaited<ReturnType<EmailClient['emails']['send']>>) => {
      const send = jest.fn<Promise<typeof result>, [SentEmail]>(() => Promise.resolve(result));
      return { send, client: { emails: { send } } as unknown as EmailClient };
    };

    it('sends one branded email, naming the organization, with a signed accept link', async () => {
      const { send, client } = resendWith({ data: { id: 'email-1' }, error: null, headers: null });

      await createInvitationEmailSender(new EmailService(client, FROM))(invitationEmail);

      expect(send).toHaveBeenCalledTimes(1);
      const [message] = send.mock.calls[0];

      expect(message).toMatchObject({
        from: FROM,
        to: 'new.hire@example.com',
        subject: 'Join Brickstone Realty on Leaseting',
      });
      expect(message.html).toContain('Brickstone Realty');
      expect(message.html).toContain('Accept invitation');
      expect(message.text).toContain('Olive Owner invited you to join Brickstone Realty on Leaseting as an Admin.');

      const token = acceptLinkIn(message.text);
      expect(token).not.toBeNull();
      expect(acceptLinkIn(message.html)).toBe(token);
      expect(isInvitationTokenValid(token!, invitation)).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    });

    it('fails loudly when Resend refuses, so the invitation rolls back', async () => {
      const { client } = resendWith({
        data: null,
        error: { name: 'validation_error', message: 'Domain not verified', statusCode: 403 },
        headers: null,
      } as never);

      await expect(createInvitationEmailSender(new EmailService(client, FROM))(invitationEmail)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(error).toHaveBeenCalledWith(expect.stringContaining('Domain not verified'));
    });

    it('surfaces a failed send that Better Auth would swallow, so the invite is not saved', async () => {
      const { client } = resendWith({
        data: null,
        error: { name: 'validation_error', message: 'Domain not verified', statusCode: 403 },
        headers: null,
      } as never);
      const sender = createInvitationEmailSender(new EmailService(client, FROM));
      // Better Auth's runInBackgroundOrAwait: awaits the hook, logs and drops what it throws.
      const betterAuthCreate = async () => {
        await sender(invitationEmail).catch(() => undefined);
        return 'invitation';
      };

      await expect(betterAuthCreate()).resolves.toBe('invitation');
      await expect(surfaceInvitationEmailFailure(betterAuthCreate)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('with RESEND_API_KEY unset', () => {
    it('logs the accept link instead of sending', async () => {
      const email = new EmailService(null, undefined);

      await expect(email.send({ to: 'x@example.com', subject: 's', template: null as never, text: 't' })).resolves.toBe(
        'logged',
      );
      await createInvitationEmailSender(email)(invitationEmail);

      const logged = String(warn.mock.calls.at(-1)?.[0]);
      expect(logged).toContain('new.hire@example.com');
      const token = acceptLinkIn(logged);
      expect(token).not.toBeNull();
      expect(isInvitationTokenValid(token!, invitation)).toBe(true);
    });
  });
});
