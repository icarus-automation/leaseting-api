import { emailService } from '../email/email.service';
import type { EmailService } from '../email/email.service';
import { createInvitationToken, invitationAcceptUrl } from './invitation-token';
import type { OrganizationMemberRole } from './organization-roles';
import { ROLE_METADATA } from './permissions';

/** The fields of Better Auth's `sendInvitationEmail` payload this hook reads. */
export interface InvitationEmailData {
  email: string;
  organization: { name: string; contactEmail?: string | null };
  invitation: { id: string; role: string; expiresAt: Date | string };
  inviter: { user: { name: string } };
}

type StaffInviteMailer = Pick<EmailService, 'staffInvite'>;

export type InvitationEmailSender = (data: InvitationEmailData) => Promise<void>;

/** Nest token for the app's [InvitationEmailSender]. */
export const INVITATION_EMAIL_SENDER = Symbol('INVITATION_EMAIL_SENDER');

/**
 * Builds the organization plugin's `sendInvitationEmail` hook. The send is
 * queued until the surrounding transaction commits, and a Resend failure does
 * not roll the invitation back.
 */
export function createInvitationEmailSender(email: StaffInviteMailer): InvitationEmailSender {
  return async (data: InvitationEmailData): Promise<void> => {
    const expiresAt = new Date(data.invitation.expiresAt);
    await email.staffInvite({
      to: data.email,
      replyTo: data.organization.contactEmail ?? null,
      invitationId: data.invitation.id,
      expiresAt,
      orgName: data.organization.name,
      inviterName: data.inviter.user.name,
      roleLabel: ROLE_METADATA[data.invitation.role as OrganizationMemberRole]?.label ?? data.invitation.role,
      acceptUrl: invitationAcceptUrl(createInvitationToken({ id: data.invitation.id, expiresAt })),
    });
  };
}

/** The app's sender: Resend, or the log without RESEND_API_KEY. */
export const sendInvitationEmail = createInvitationEmailSender(emailService);
