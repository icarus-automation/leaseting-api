import { randomBytes } from 'node:crypto';

/** Cryptographically strong one-time password; never persisted in plaintext. */
export function generateTemporaryPassword(): string {
  return randomBytes(18).toString('base64url');
}
