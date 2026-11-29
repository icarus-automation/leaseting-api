import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';

import { normalizePersonName } from '../../common/utils/person-name.util';

export interface NewCredentialUserInput {
  name: string;
  email: string;
  /** Omitted for an invited login. The person sets it from the emailed link. */
  password?: string;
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

  await tx.account.create({
    data: {
      userId: user.id,
      accountId: user.id,
      providerId: 'credential',
      password: input.password === undefined ? null : await hashPassword(input.password),
    },
  });

  return user;
}
