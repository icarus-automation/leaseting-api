import { createHmac, timingSafeEqual } from 'node:crypto';

import { env } from '../config/env.config';

export interface SignedInvitation {
  id: string;
  expiresAt: Date;
}

// Domain separation: the auth secret signs other things too.
const TOKEN_PURPOSE = 'leaseting:invitation:v1';

const TOKEN_SEPARATOR = '.';

const ACCEPT_PATH = '/accept-invite';

function signature(invitation: SignedInvitation, secret: string): string {
  return createHmac('sha256', secret)
    .update(`${TOKEN_PURPOSE}:${invitation.id}:${invitation.expiresAt.getTime()}`)
    .digest('base64url');
}

/**
 * The secret in an invitation link, `<invitation id>.<signature>`. Staff can
 * read invitation ids in the pending list, so an id alone must never accept an
 * invitation. The signature covers the expiry too: resending moves it, which
 * retires every earlier link.
 */
export function createInvitationToken(invitation: SignedInvitation, secret = env.BETTER_AUTH_SECRET): string {
  return `${invitation.id}${TOKEN_SEPARATOR}${signature(invitation, secret)}`;
}

/** The invitation id a token names, or null when it is malformed. Not proof of anything until verified. */
export function readInvitationId(token: string): string | null {
  const [id, sig, ...rest] = token.split(TOKEN_SEPARATOR);
  return id && sig && rest.length === 0 ? id : null;
}

export function isInvitationTokenValid(
  token: string,
  invitation: SignedInvitation,
  secret = env.BETTER_AUTH_SECRET,
): boolean {
  const expected = Buffer.from(createInvitationToken(invitation, secret));
  const actual = Buffer.from(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** The staff web app page that accepts the invitation. */
export function invitationAcceptUrl(token: string, baseUrl = env.STAFF_APP_URL): string {
  return `${baseUrl.replace(/\/+$/, '')}${ACCEPT_PATH}?token=${encodeURIComponent(token)}`;
}
