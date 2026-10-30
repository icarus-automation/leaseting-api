import { AsyncLocalStorage } from 'node:async_hooks';
import { createElement } from 'react';

import { emailService } from '../email/email.service';
import type { EmailDelivery, EmailMessage } from '../email/email.service';
import { InvitationEmail, invitationEmailSubject, invitationEmailText } from '../email/templates/invitation-email';
import type { InvitationEmailProps } from '../email/templates/invitation-email';
import { createInvitationToken, invitationAcceptUrl } from './invitation-token';
import type { OrganizationMemberRole } from './organization-roles';
import { ROLE_METADATA } from './permissions';

/** The fields of Better Auth's `sendInvitationEmail` payload this hook reads. */
export interface InvitationEmailData {
  email: string;
  organization: { name: string };
  invitation: { id: string; role: string; expiresAt: Date | string };
  inviter: { user: { name: string } };
}

type EmailSender = { send(message: EmailMessage): Promise<EmailDelivery> };

export type InvitationEmailSender = (data: InvitationEmailData) => Promise<void>;

/** Nest token for the app's [InvitationEmailSender]. */
export const INVITATION_EMAIL_SENDER = Symbol('INVITATION_EMAIL_SENDER');

const sendFailures = new AsyncLocalStorage<{ error?: Error }>();

/**
 * Runs a Better Auth call that may send an invitation email, and throws what
 * the send threw once the call returns. Better Auth awaits
 * `sendInvitationEmail` but catches and only logs its errors, which would save
 * an invitation nobody received. Thrown inside the change's transaction, the
 * failure rolls the invitation back instead.
 */
export async function surfaceInvitationEmailFailure<T>(call: () => Promise<T>): Promise<T> {
  const outcome: { error?: Error } = {};
  const result = await sendFailures.run(outcome, call);
  if (outcome.error) throw outcome.error;
  return result;
}

/**
 * Builds the organization plugin's `sendInvitationEmail` hook. Better Auth
 * calls it on invite and InvitationsService on resend, both inside the change's
 * transaction, so a send that fails rolls the change back instead of leaving an
 * invitation nobody received.
 */
export function createInvitationEmailSender(email: EmailSender): InvitationEmailSender {
  return async (data: InvitationEmailData): Promise<void> => {
    const expiresAt = new Date(data.invitation.expiresAt);
    const props: InvitationEmailProps = {
      organizationName: data.organization.name,
      inviterName: data.inviter.user.name,
      roleLabel: ROLE_METADATA[data.invitation.role as OrganizationMemberRole]?.label ?? data.invitation.role,
      acceptUrl: invitationAcceptUrl(createInvitationToken({ id: data.invitation.id, expiresAt })),
      expiresAt,
    };

    try {
      await email.send({
        to: data.email,
        subject: invitationEmailSubject(props),
        template: createElement(InvitationEmail, props),
        text: invitationEmailText(props),
      });
    } catch (error) {
      // Inside surfaceInvitationEmailFailure, Better Auth is the caller and would swallow it.
      const outcome = sendFailures.getStore();
      if (!outcome) throw error;
      outcome.error = error instanceof Error ? error : new Error(String(error));
    }
  };
}

/** The app's sender: Resend, or the log without RESEND_API_KEY. */
export const sendInvitationEmail = createInvitationEmailSender(emailService);
