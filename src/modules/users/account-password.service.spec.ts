import { ConflictException } from '@nestjs/common';
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { bearer } from 'better-auth/plugins';

import { AccountPasswordService, ACCOUNT_PASSWORD_MESSAGES } from './account-password.service';

type Row = Record<string, unknown> & { id: string };

/**
 * A real Better Auth on its in-memory adapter, so "Add password" is checked
 * against the library's own setPassword and sign-in, not a stand-in for them.
 */
function setup() {
  const db: Record<string, Row[]> = { user: [], session: [], account: [], verification: [] };
  const auth = betterAuth({
    secret: 'test-better-auth-secret-at-least-32-chars',
    baseURL: 'http://localhost:8000',
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    plugins: [bearer()],
    logger: { disabled: true },
  });

  // The service reads accounts through Prisma; these read the same rows Better Auth writes.
  const credentialRows = (userId: string) =>
    db.account.filter((row) => row.userId === userId && row.providerId === 'credential');
  const prisma = {
    account: {
      findMany: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(credentialRows(where.userId).map((row) => ({ password: (row.password as string | null) ?? null }))),
      ),
      count: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(credentialRows(where.userId).filter((row) => row.password).length),
      ),
    },
  };
  const service = new AccountPasswordService(prisma as never, auth);

  /** A signed-in user with only the given accounts, e.g. someone who joined with Google. */
  const signedInUser = async (email: string, accounts: { providerId: string; password?: string | null }[]) => {
    const context = await auth.$context;
    const user = await context.internalAdapter.createUser({ email, name: 'Grace Hopper', emailVerified: true });
    for (const account of accounts) {
      await context.internalAdapter.createAccount({
        userId: user.id,
        providerId: account.providerId,
        accountId: account.providerId === 'credential' ? user.id : `google-${user.id}`,
        password: account.password ?? null,
      });
    }
    const session = await context.internalAdapter.createSession(user.id);
    return { user, headers: { authorization: `Bearer ${session.token}` } };
  };

  const signIn = (email: string, password: string) =>
    auth.api.signInEmail({ body: { email, password } }).then(
      () => true,
      () => false,
    );

  return { db, service, signedInUser, signIn, credentialRows };
}

// Better Auth hashes with scrypt on purpose; under a full parallel run a few
// hashes per test can outlast jest's 5 s default.
const REAL_HASHING_TIMEOUT_MS = 30_000;

describe('AccountPasswordService', () => {
  jest.setTimeout(REAL_HASHING_TIMEOUT_MS);

  it('creates a credential account through Better Auth for a Google-only user, who can then sign in with it', async () => {
    const { service, signedInUser, signIn, credentialRows } = setup();
    const { user, headers } = await signedInUser('grace@example.com', [{ providerId: 'google' }]);

    await expect(service.hasPassword(user.id)).resolves.toBe(false);
    await service.addPassword(user.id, headers, 'a-strong-password');

    expect(credentialRows(user.id)).toHaveLength(1);
    expect(credentialRows(user.id)[0].password).toEqual(expect.any(String));
    expect(credentialRows(user.id)[0].password).not.toBe('a-strong-password');
    await expect(service.hasPassword(user.id)).resolves.toBe(true);
    await expect(signIn('grace@example.com', 'a-strong-password')).resolves.toBe(true);
    await expect(signIn('grace@example.com', 'another-password')).resolves.toBe(false);
  });

  it('fills in an empty credential account instead of adding a second one', async () => {
    const { service, signedInUser, signIn, credentialRows } = setup();
    const { user, headers } = await signedInUser('ada@example.com', [
      { providerId: 'credential', password: null },
      { providerId: 'google' },
    ]);

    await service.addPassword(user.id, headers, 'a-strong-password');

    expect(credentialRows(user.id)).toHaveLength(1);
    await expect(signIn('ada@example.com', 'a-strong-password')).resolves.toBe(true);
  });

  it('refuses someone who already has a password, and leaves it unchanged', async () => {
    const { service, signedInUser, signIn } = setup();
    const { user, headers } = await signedInUser('alan@example.com', []);
    await service.addPassword(user.id, headers, 'first-password');

    await expect(service.addPassword(user.id, headers, 'second-password')).rejects.toThrow(
      new ConflictException(ACCOUNT_PASSWORD_MESSAGES.alreadySet),
    );
    await expect(signIn('alan@example.com', 'first-password')).resolves.toBe(true);
    await expect(signIn('alan@example.com', 'second-password')).resolves.toBe(false);
  });
});
