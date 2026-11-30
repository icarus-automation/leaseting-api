import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';

import { normalizePersonName } from '../../common/utils/person-name.util';

/** Better Auth's provider id for email and password sign-in. */
export const CREDENTIAL_PROVIDER_ID = 'credential';

export interface NewCredentialUserInput {
  name: string;
  email: string;
  /** Omitted for an invited login. The person sets it from the emailed link. */
  password?: string;
}

/** Gives a user the email-and-password account Better Auth signs in with. */
export async function createCredentialAccount(
  tx: Prisma.TransactionClient,
  userId: string,
  password?: string,
): Promise<void> {
  await tx.account.create({
    data: {
      userId,
      accountId: userId,
      providerId: CREDENTIAL_PROVIDER_ID,
      password: password === undefined ? null : await hashPassword(password),
    },
  });
}

export async function createCredentialUser(
  tx: Prisma.TransactionClient,
  input: NewCredentialUserInput,
  role: 'user' | 'admin' = 'user',
) {
  const email = input.email.trim().toLowerCase();

  const existing = await tx.user.findUnique({ where: { email } });
  if (existing) throw new ConflictException('Email already in use');

  const user = await tx.user.create({
    data: {
      email,
      name: normalizePersonName(input.name),
      emailVerified: true,
      role,
    },
  });

  await createCredentialAccount(tx, user.id, input.password);
  return user;
}
