import { Prisma } from '@prisma/client';

import { CREDENTIAL_PROVIDER_ID } from '../../core/auth/provisioning';

const GOOGLE_PROVIDER_ID = 'google';

/** What the accept flow reads about the user row of the invited email. */
export const INVITEE_SELECT = {
  id: true,
  name: true,
  email: true,
  emailVerified: true,
  accounts: { select: { providerId: true, password: true } },
  _count: { select: { members: true } },
} satisfies Prisma.UserSelect;

export type InviteeRow = Prisma.UserGetPayload<{ select: typeof INVITEE_SELECT }>;

/**
 * How the invited email can sign in today.
 * - `new`: no user row. The invitee picks a name and a password.
 * - `unclaimed`: a row with no way to sign in and no memberships, left by an
 *   earlier sign-in that did not finish. Joining treats it like `new`.
 * - `existing`: an account that proves itself with its password or with Google.
 */
export type InviteeAccount =
  | { kind: 'new' }
  | { kind: 'unclaimed'; user: InviteeRow }
  | { kind: 'existing'; user: InviteeRow; passwordHash: string | null; hasGoogle: boolean };

export function inviteeAccountOf(row: InviteeRow | null): InviteeAccount {
  if (!row) return { kind: 'new' };
  if (row.accounts.length === 0 && row._count.members === 0) return { kind: 'unclaimed', user: row };

  const credential = row.accounts.find((account) => account.providerId === CREDENTIAL_PROVIDER_ID && account.password);
  return {
    kind: 'existing',
    user: row,
    passwordHash: credential?.password ?? null,
    hasGoogle: row.accounts.some((account) => account.providerId === GOOGLE_PROVIDER_ID),
  };
}
