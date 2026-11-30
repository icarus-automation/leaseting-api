import { MemberStatus } from '@prisma/client';

import { normalizeEmail } from '../../common/utils/email.util';
import { isDedicatedAppRole } from './organization-roles';

export const GOOGLE_SIGN_IN_ERROR = {
  noAccess: 'no access',
  deactivated: 'deactivated',
  notStaff: 'not a staff account',
  unverified: 'unverified google email',
  inviteEmailMismatch: 'invite email mismatch',
  inviteInvalid: 'invite invalid',
  inviteExpired: 'invite expired',
  inviteRevoked: 'invite revoked',
  inviteDeclined: 'invite declined',
  inviteAlreadyAccepted: 'invite already accepted',
  inviteAmbiguous: 'invite ambiguous',
  inviteRoleUnavailable: 'invite role unavailable',
  inviteNotFinished: 'invite not finished',
} as const;

export type GoogleSignInError = (typeof GOOGLE_SIGN_IN_ERROR)[keyof typeof GOOGLE_SIGN_IN_ERROR];

export type GoogleSignInDecision =
  | { kind: 'sign-in' }
  | { kind: 'accept-invitation'; invitationId: string; organizationId: string }
  | { kind: 'refuse'; message: GoogleSignInError };

export interface GoogleMembershipFact {
  id: string;
  organizationId: string;
  role: string;
  status: MemberStatus;
  createdAt: Date;
}

export interface GoogleInvitationFact {
  id: string;
  organizationId: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: Date;
}

/** A token the request presented. `sourcesDisagree` means the callback state and the id-token body named different tokens. */
export type GoogleTokenFact =
  | { present: false }
  | {
      present: true;
      sourcesDisagree: boolean;
      invitation: GoogleInvitationFact | null;
      signatureValid: boolean;
    };

export interface GoogleSignInFacts {
  email: string;
  emailVerified: boolean;
  memberships: GoogleMembershipFact[];
  /** Invitations stored for the Google email. Used only when no token was presented. */
  invitationsForEmail: GoogleInvitationFact[];
  token: GoogleTokenFact;
  now: Date;
}

const INVITATION_STATUS = {
  pending: 'pending',
  accepted: 'accepted',
  rejected: 'rejected',
  canceled: 'canceled',
} as const;

function refuse(message: GoogleSignInError): GoogleSignInDecision {
  return { kind: 'refuse', message };
}

function signIn(): GoogleSignInDecision {
  return { kind: 'sign-in' };
}

function accept(invitation: GoogleInvitationFact): GoogleSignInDecision {
  return { kind: 'accept-invitation', invitationId: invitation.id, organizationId: invitation.organizationId };
}

function isExpired(invitation: { expiresAt: Date }, now: Date): boolean {
  return invitation.expiresAt.getTime() <= now.getTime();
}

function activeStaff(memberships: GoogleMembershipFact[]): GoogleMembershipFact[] {
  return memberships.filter(
    (membership) => !isDedicatedAppRole(membership.role) && membership.status === MemberStatus.ACTIVE,
  );
}

function membershipIn(memberships: GoogleMembershipFact[], organizationId: string): GoogleMembershipFact | undefined {
  return memberships.find((membership) => membership.organizationId === organizationId);
}

function isPendingUnexpiredStaff(invitation: GoogleInvitationFact, now: Date): boolean {
  return (
    invitation.status === INVITATION_STATUS.pending &&
    !isExpired(invitation, now) &&
    !isDedicatedAppRole(invitation.role)
  );
}

/**
 * A presented token that must not accept. An active staff membership still
 * signs in: a stale link in the address bar must not lock out someone who
 * already belongs.
 */
function unusable(active: GoogleMembershipFact[], message: GoogleSignInError): GoogleSignInDecision {
  if (active.length > 0) return signIn();
  return refuse(message);
}

function unusableReason(
  invitation: GoogleInvitationFact,
  signatureValid: boolean,
  memberships: GoogleMembershipFact[],
  now: Date,
): GoogleSignInError | null {
  if (!signatureValid) return GOOGLE_SIGN_IN_ERROR.inviteInvalid;
  if (invitation.status === INVITATION_STATUS.canceled) return GOOGLE_SIGN_IN_ERROR.inviteRevoked;
  if (invitation.status === INVITATION_STATUS.rejected) return GOOGLE_SIGN_IN_ERROR.inviteDeclined;
  if (invitation.status === INVITATION_STATUS.accepted) {
    const membership = membershipIn(memberships, invitation.organizationId);
    if (membership?.status === MemberStatus.ACTIVE) return null;
    return GOOGLE_SIGN_IN_ERROR.inviteAlreadyAccepted;
  }
  if (invitation.status === INVITATION_STATUS.pending && isExpired(invitation, now)) {
    return GOOGLE_SIGN_IN_ERROR.inviteExpired;
  }
  if (invitation.status === INVITATION_STATUS.pending) return null;
  return GOOGLE_SIGN_IN_ERROR.inviteInvalid;
}

function decideToken(
  facts: GoogleSignInFacts,
  email: string,
  active: GoogleMembershipFact[],
): GoogleSignInDecision {
  const token = facts.token;
  if (!token.present) return refuse(GOOGLE_SIGN_IN_ERROR.inviteInvalid);

  if (token.sourcesDisagree || !token.invitation) return unusable(active, GOOGLE_SIGN_IN_ERROR.inviteInvalid);

  const invitation = token.invitation;
  if (normalizeEmail(invitation.email) !== email) return refuse(GOOGLE_SIGN_IN_ERROR.inviteEmailMismatch);
  if (isDedicatedAppRole(invitation.role)) return refuse(GOOGLE_SIGN_IN_ERROR.notStaff);

  const reason = unusableReason(invitation, token.signatureValid, facts.memberships, facts.now);
  if (reason) return unusable(active, reason);

  const membership = membershipIn(facts.memberships, invitation.organizationId);
  if (invitation.status === INVITATION_STATUS.accepted && membership?.status === MemberStatus.ACTIVE) return signIn();
  if (invitation.status === INVITATION_STATUS.pending && membership?.status === MemberStatus.DEACTIVATED) {
    return refuse(GOOGLE_SIGN_IN_ERROR.deactivated);
  }
  if (invitation.status === INVITATION_STATUS.pending && membership?.status === MemberStatus.ACTIVE) return signIn();
  if (invitation.status === INVITATION_STATUS.pending && !isExpired(invitation, facts.now)) return accept(invitation);

  return unusable(active, GOOGLE_SIGN_IN_ERROR.inviteInvalid);
}

/**
 * Who may finish a Google sign-in. Staff is every role that is not a
 * dedicated app role, including roles this process does not know yet.
 */
export function decideGoogleSignIn(facts: GoogleSignInFacts): GoogleSignInDecision {
  const email = normalizeEmail(facts.email);
  if (!email) return refuse(GOOGLE_SIGN_IN_ERROR.noAccess);
  if (!facts.emailVerified) return refuse(GOOGLE_SIGN_IN_ERROR.unverified);

  if (facts.memberships.some((membership) => isDedicatedAppRole(membership.role))) {
    return refuse(GOOGLE_SIGN_IN_ERROR.notStaff);
  }

  const active = activeStaff(facts.memberships);
  if (facts.token.present) return decideToken(facts, email, active);
  if (active.length > 0) return signIn();

  const pending = facts.invitationsForEmail.filter((invitation) => isPendingUnexpiredStaff(invitation, facts.now));
  if (pending.length === 1) {
    const invitation = pending[0];
    const membership = membershipIn(facts.memberships, invitation.organizationId);
    if (membership?.status === MemberStatus.DEACTIVATED) return refuse(GOOGLE_SIGN_IN_ERROR.deactivated);
    if (membership?.status === MemberStatus.ACTIVE) return signIn();
    return accept(invitation);
  }
  if (pending.length > 1) return refuse(GOOGLE_SIGN_IN_ERROR.inviteAmbiguous);

  if (
    facts.memberships.some(
      (membership) => !isDedicatedAppRole(membership.role) && membership.status === MemberStatus.DEACTIVATED,
    )
  ) {
    return refuse(GOOGLE_SIGN_IN_ERROR.deactivated);
  }
  return refuse(GOOGLE_SIGN_IN_ERROR.noAccess);
}
