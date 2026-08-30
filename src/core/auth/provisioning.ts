import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';

// Organization-plugin member roles. `tenant` is Residence Care only.
export type OrganizationMemberRole = 'owner' | 'admin' | 'member' | 'tenant';

export const STAFF_ROLES: OrganizationMemberRole[] = ['owner', 'admin', 'member'];
export const FINANCIAL_MUTATION_ROLES: OrganizationMemberRole[] = ['owner', 'admin'];

export interface NewCredentialUserInput {
  name: string;
  email: string;
  password: string;
}

// Creates a Better Auth user plus a `credential` account hashed with Better Auth's default scrypt
// -- the exact shape its sign-in flow expects -- so the new account can log in immediately. Public
// sign-up is disabled, so this is the only way accounts get created (seed.ts, internal onboarding
// endpoints). System role stays 'user' unless overridden; organization authority is granted
// separately via `members`.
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
