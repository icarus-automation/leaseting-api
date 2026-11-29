import { createHmac, timingSafeEqual } from 'node:crypto';

import { env } from '../config/env.config';
import { INVITATION_LIFETIME_SECONDS } from './organization-roles';

export interface SignedSetPassword {
  userId: string;
  expiresAt: Date;
}

const TOKEN_PURPOSE = 'leaseting:set-password:v1';
const TOKEN_SEPARATOR = '.';
const IDENTIFIER_PREFIX = 'leaseting-set-password:';

export function setPasswordIdentifier(userId: string): string {
  return `${IDENTIFIER_PREFIX}${userId}`;
}

export function setPasswordExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + INVITATION_LIFETIME_SECONDS * 1000);
}

function signature(link: SignedSetPassword, secret: string): string {
  return createHmac('sha256', secret)
    .update(`${TOKEN_PURPOSE}:${link.userId}:${link.expiresAt.getTime()}`)
    .digest('base64url');
}

/** `<userId>.<signature>`. The signature covers the stored expiry, so a resend retires the old link. */
export function createSetPasswordToken(link: SignedSetPassword, secret = env.BETTER_AUTH_SECRET): string {
  return `${link.userId}${TOKEN_SEPARATOR}${signature(link, secret)}`;
}

export function readSetPasswordUserId(token: string): string | null {
  const [userId, sig, ...rest] = token.split(TOKEN_SEPARATOR);
  return userId && sig && rest.length === 0 ? userId : null;
}

export function isSetPasswordTokenValid(
  token: string,
  link: SignedSetPassword,
  secret = env.BETTER_AUTH_SECRET,
): boolean {
  const expected = Buffer.from(createSetPasswordToken(link, secret));
  const actual = Buffer.from(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function setPasswordUrl(token: string, baseUrl = env.STAFF_APP_URL): string {
  return `${baseUrl.replace(/\/+$/, '')}/set-password?token=${encodeURIComponent(token)}`;
}
