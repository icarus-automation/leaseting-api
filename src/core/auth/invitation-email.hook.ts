import { Logger } from '@nestjs/common';

import { prisma } from '../database/prisma.client';
import { emailService } from '../email/email.service';
import type { EmailService } from '../email/email.service';
import { CustomRoleReader, findCustomRoles, roleNameOf } from './custom-roles';
import { createInvitationToken, invitationAcceptUrl } from './invitation-token';

/** The fields of Better Auth's `sendInvitationEmail` payload this hook reads. */
export interface InvitationEmailData {
  email: string;
  organization: { id: string; name: string; contactEmail?: string | null };
  invitation: { id: string; role: string; expiresAt: Date | string };
  inviter: { user: { name: string } };
}

type StaffInviteMailer = Pick<EmailService, 'staffInvite'>;

export type InvitationEmailSender = (data: InvitationEmailData) => Promise<void>;

/** Nest token for the app's [InvitationEmailSender]. */
export const INVITATION_EMAIL_SENDER = Symbol('INVITATION_EMAIL_SENDER');

/** Shown when a role value names no role that still exists. Never the raw id. */
export const UNKNOWN_ROLE_LABEL = 'Team member';

const logger = new Logger('InvitationEmail');

/**
 * The invite's display role: a system role's label or a custom role's name.
 * A custom role's value is its UUID, so it is looked up in the organization's
 * roles. A missing role or a failed lookup falls back to [UNKNOWN_ROLE_LABEL]
 * rather than dropping the email.
 */
export async function invitationRoleLabel(db: CustomRoleReader, organizationId: string, role: string): Promise<string> {
  try {
    return roleNameOf(role, await findCustomRoles(db, organizationId, [role])) ?? UNKNOWN_ROLE_LABEL;
  } catch (error) {
    logger.warn(`Could not resolve role ${role} in organization ${organizationId}: ${String(error)}`);
    return UNKNOWN_ROLE_LABEL;
  }
}

/**
 * Builds the organization plugin's `sendInvitationEmail` hook. The send is
 * queued until the surrounding transaction commits, and a Resend failure does
 * not roll the invitation back.
 */
export function createInvitationEmailSender(email: StaffInviteMailer, roles: CustomRoleReader): InvitationEmailSender {
  return async (data: InvitationEmailData): Promise<void> => {
    const expiresAt = new Date(data.invitation.expiresAt);
    await email.staffInvite({
      to: data.email,
      replyTo: data.organization.contactEmail ?? null,
      invitationId: data.invitation.id,
      expiresAt,
      orgName: data.organization.name,
      inviterName: data.inviter.user.name,
      roleLabel: await invitationRoleLabel(roles, data.organization.id, data.invitation.role),
      acceptUrl: invitationAcceptUrl(createInvitationToken({ id: data.invitation.id, expiresAt })),
    });
  };
}

/**
 * The app's sender: Resend, or the log without RESEND_API_KEY. Custom roles
 * are read on the base client: the hook runs after commit, and
 * `organization_roles` is not under RLS.
 */
export const sendInvitationEmail = createInvitationEmailSender(emailService, prisma);
