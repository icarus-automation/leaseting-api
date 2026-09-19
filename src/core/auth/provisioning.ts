import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';

export interface NewCredentialUserInput {
  name: string;
  email: string;
  password: string;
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
      name: input.name,
      emailVerified: true,
      role,
    },
  });

  await tx.account.create({
    data: {
      userId: user.id,
      accountId: user.id,
      providerId: 'credential',
      password: await hashPassword(input.password),
    },
  });

  return user;
}
