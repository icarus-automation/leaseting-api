import { MemberStatus } from '@prisma/client';

import {
  GOOGLE_SIGN_IN_ERROR,
  GoogleInvitationFact,
  GoogleMembershipFact,
  GoogleSignInDecision,
  GoogleSignInFacts,
  decideGoogleSignIn,
} from './google-sign-in';

const NOW = new Date('2026-10-30T12:00:00.000Z');
const UNEXPIRED = new Date('2026-11-06T12:00:00.000Z');
const EXPIRED = new Date('2026-10-01T12:00:00.000Z');

function membership(overrides: Partial<GoogleMembershipFact> & Pick<GoogleMembershipFact, 'role' | 'status'>): GoogleMembershipFact {
  return {
    id: 'member-1',
    organizationId: 'org-1',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function invitation(
  overrides: Partial<GoogleInvitationFact> & Pick<GoogleInvitationFact, 'status'>,
): GoogleInvitationFact {
  return {
    id: 'invite-1',
    organizationId: 'org-1',
    email: 'ada@example.com',
    role: 'member',
    expiresAt: UNEXPIRED,
    ...overrides,
  };
}

function facts(overrides: Partial<GoogleSignInFacts> = {}): GoogleSignInFacts {
  return {
    email: 'ada@example.com',
    emailVerified: true,
    memberships: [],
    invitationsForEmail: [],
    token: { present: false },
    now: NOW,
    ...overrides,
  };
}

function tokenFor(invite: GoogleInvitationFact, overrides: { sourcesDisagree?: boolean; signatureValid?: boolean } = {}) {
  return {
    present: true as const,
    sourcesDisagree: overrides.sourcesDisagree ?? false,
    invitation: overrides.sourcesDisagree ? null : invite,
    signatureValid: overrides.signatureValid ?? true,
  };
}

const invited = invitation({ status: 'pending' });

const cases: { name: string; facts: GoogleSignInFacts; expected: GoogleSignInDecision }[] = [
  {
    name: 'invited email accepts',
    facts: facts({ token: tokenFor(invited) }),
    expected: { kind: 'accept-invitation', invitationId: invited.id, organizationId: invited.organizationId },
  },
  {
    name: 'non-matching email on an invite refuses invite email mismatch',
    facts: facts({ email: 'other@example.com', token: tokenFor(invited) }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.inviteEmailMismatch },
  },
  {
    name: 'unknown email refuses no access',
    facts: facts({ email: 'nobody@example.com' }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.noAccess },
  },
  {
    name: 'tenant email refuses not a staff account',
    facts: facts({
      memberships: [membership({ role: 'resident', status: MemberStatus.ACTIVE })],
      token: tokenFor(invited),
    }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.notStaff },
  },
  {
    name: 'attendant email refuses not a staff account',
    facts: facts({
      memberships: [membership({ role: 'parking_attendant', status: MemberStatus.DEACTIVATED })],
    }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.notStaff },
  },
  {
    name: 'deactivated-only refuses deactivated',
    facts: facts({
      memberships: [membership({ role: 'admin', status: MemberStatus.DEACTIVATED })],
    }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.deactivated },
  },
  {
    name: 'deactivated in one org plus active staff in another is sign-in',
    facts: facts({
      memberships: [
        membership({ id: 'member-off', organizationId: 'org-off', role: 'member', status: MemberStatus.DEACTIVATED }),
        membership({ id: 'member-on', organizationId: 'org-on', role: 'admin', status: MemberStatus.ACTIVE }),
      ],
    }),
    expected: { kind: 'sign-in' },
  },
  {
    name: 'existing staff is sign-in',
    facts: facts({
      memberships: [membership({ role: 'owner', status: MemberStatus.ACTIVE })],
    }),
    expected: { kind: 'sign-in' },
  },
  {
    name: 'two pending invites and no token is invite ambiguous',
    facts: facts({
      invitationsForEmail: [
        invitation({ id: 'invite-a', organizationId: 'org-a', status: 'pending' }),
        invitation({ id: 'invite-b', organizationId: 'org-b', status: 'pending' }),
      ],
    }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.inviteAmbiguous },
  },
  {
    name: 'one pending invite and no token is accept-invitation',
    facts: facts({ invitationsForEmail: [invited] }),
    expected: { kind: 'accept-invitation', invitationId: invited.id, organizationId: invited.organizationId },
  },
  {
    name: 'replay of an accepted invite for an active member is sign-in',
    facts: facts({
      memberships: [membership({ role: 'member', status: MemberStatus.ACTIVE })],
      token: tokenFor(invitation({ status: 'accepted' })),
    }),
    expected: { kind: 'sign-in' },
  },
  {
    name: 'blank email is no access even with an active membership',
    facts: facts({
      email: '   ',
      memberships: [membership({ role: 'admin', status: MemberStatus.ACTIVE })],
    }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.noAccess },
  },
  {
    name: 'unverified google email does not read memberships',
    facts: facts({
      emailVerified: false,
      memberships: [membership({ role: 'admin', status: MemberStatus.ACTIVE })],
    }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.unverified },
  },
  {
    name: 'email mismatch beats an active staff membership',
    facts: facts({
      email: 'ada@example.com',
      memberships: [membership({ role: 'admin', status: MemberStatus.ACTIVE })],
      token: tokenFor(invitation({ status: 'pending', email: 'other@example.com' })),
    }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.inviteEmailMismatch },
  },
  {
    name: 'a dedicated-app invitation role is not a staff account',
    facts: facts({ token: tokenFor(invitation({ status: 'pending', role: 'resident' })) }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.notStaff },
  },
  {
    name: 'a stale token does not lock out active staff',
    facts: facts({
      memberships: [membership({ role: 'member', status: MemberStatus.ACTIVE })],
      token: tokenFor(invitation({ status: 'pending', expiresAt: EXPIRED }), { signatureValid: false }),
    }),
    expected: { kind: 'sign-in' },
  },
  {
    name: 'an expired token with no active staff is invite expired',
    facts: facts({ token: tokenFor(invitation({ status: 'pending', expiresAt: EXPIRED })) }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.inviteExpired },
  },
  {
    name: 'a revoked token is invite revoked',
    facts: facts({ token: tokenFor(invitation({ status: 'canceled' })) }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.inviteRevoked },
  },
  {
    name: 'a declined token is invite declined',
    facts: facts({ token: tokenFor(invitation({ status: 'rejected' })) }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.inviteDeclined },
  },
  {
    name: 'an invite accepted by someone else is invite already accepted',
    facts: facts({ token: tokenFor(invitation({ status: 'accepted' })) }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.inviteAlreadyAccepted },
  },
  {
    name: 'disagreeing token sources are invite invalid',
    facts: facts({
      token: { present: true, sourcesDisagree: true, invitation: null, signatureValid: false },
    }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.inviteInvalid },
  },
  {
    name: 'a pending invite for a deactivated membership is deactivated',
    facts: facts({
      memberships: [membership({ role: 'member', status: MemberStatus.DEACTIVATED })],
      token: tokenFor(invited),
    }),
    expected: { kind: 'refuse', message: GOOGLE_SIGN_IN_ERROR.deactivated },
  },
  {
    name: 'an unknown future role is staff',
    facts: facts({
      memberships: [membership({ role: 'accountant', status: MemberStatus.ACTIVE })],
    }),
    expected: { kind: 'sign-in' },
  },
];

describe('decideGoogleSignIn', () => {
  it.each(cases)('$name', ({ facts: input, expected }) => {
    expect(decideGoogleSignIn(input)).toEqual(expected);
  });
});
