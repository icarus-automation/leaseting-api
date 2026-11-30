// The Google guards wired to their real store, driven the way Better Auth's
// OAuth callback drives them: the endpoint context names the route template
// `/callback/:id` with the provider in `params.id`, and the invitation token
// rides in the OAuth state. Only the database and Better Auth's context
// lookups are stand-ins.
jest.mock('better-auth/api', () => ({
  APIError: class APIError extends Error {
    body: { message?: string; code?: string };
    constructor(status: string, body: { message?: string; code?: string } = {}) {
      super(body.message);
      this.body = body;
      this.name = 'APIError';
      void status;
    }
  },
  getOAuthState: jest.fn(),
}));
jest.mock('@better-auth/core/context', () => ({ getCurrentAuthContext: jest.fn() }));
jest.mock('../database/prisma.client', () => ({ prisma: {} }));

import { getCurrentAuthContext } from '@better-auth/core/context';
import { Logger } from '@nestjs/common';
import { AuditAction, MemberStatus } from '@prisma/client';
import { getOAuthState } from 'better-auth/api';

import { googleGuards, isGoogleAuthRequest, registerGoogleOrgAuth, rememberGoogleProfile } from './google-auth';
import { GOOGLE_SIGN_IN_ERROR } from './google-sign-in';
import { createInvitationToken } from './invitation-token';

interface FakeUser {
  id: string;
  name: string;
  email: string;
}
interface FakeAccount {
  userId: string;
  providerId: string;
  createdAt: Date;
}
interface FakeMember {
  id: string;
  userId: string;
  organizationId: string;
  role: string;
  status: MemberStatus;
  createdAt: Date;
}
interface FakeInvitation {
  id: string;
  organizationId: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: Date;
  propertyIds: string[];
}

const ORG = 'org-1';
const DAY_MS = 24 * 60 * 60 * 1000;

const mockedContext = getCurrentAuthContext as jest.MockedFunction<typeof getCurrentAuthContext>;
const mockedState = getOAuthState as jest.MockedFunction<typeof getOAuthState>;

/** An in-memory database holding just what the Google guards read and write. */
function fakeDatabase() {
  const users: FakeUser[] = [];
  const accounts: FakeAccount[] = [];
  const members: FakeMember[] = [];
  const invitations: FakeInvitation[] = [];
  const auditEvents: { action: AuditAction; organizationId: string; actorUserId: string | null }[] = [];

  const withAccess = (user: FakeUser | undefined) =>
    user
      ? {
          ...user,
          members: members.filter((member) => member.userId === user.id),
          accounts: accounts.filter((account) => account.userId === user.id),
        }
      : null;
  const findUser = ({ where }: { where: { id?: string; email?: string } }) =>
    withAccess(users.find((user) => (where.id ? user.id === where.id : user.email === where.email)));
  const findInvitation = ({ where }: { where: { id: string } }) =>
    invitations.find((invitation) => invitation.id === where.id) ?? null;

  const db = {
    $queryRaw: jest.fn(() => Promise.resolve([])),
    user: {
      findUnique: jest.fn((query: { where: { id?: string; email?: string } }) => Promise.resolve(findUser(query))),
      findUniqueOrThrow: jest.fn((query: { where: { id: string } }) => Promise.resolve(findUser(query)!)),
      deleteMany: jest.fn(({ where }: { where: { id: string; accounts: { none: object }; members: { none: object } } }) => {
        const index = users.findIndex(
          (user) =>
            user.id === where.id &&
            !accounts.some((account) => account.userId === user.id) &&
            !members.some((member) => member.userId === user.id),
        );
        if (index >= 0) users.splice(index, 1);
        return Promise.resolve({ count: index >= 0 ? 1 : 0 });
      }),
    },
    account: {
      findFirst: jest.fn(({ where }: { where: { userId: string; providerId: string } }) =>
        Promise.resolve(
          accounts.find((account) => account.userId === where.userId && account.providerId === where.providerId) ?? null,
        ),
      ),
      deleteMany: jest.fn(({ where }: { where: { userId: string; providerId: string; createdAt: { gte: Date } } }) => {
        const doomed = accounts.filter(
          (account) =>
            account.userId === where.userId &&
            account.providerId === where.providerId &&
            account.createdAt >= where.createdAt.gte,
        );
        for (const account of doomed) accounts.splice(accounts.indexOf(account), 1);
        return Promise.resolve({ count: doomed.length });
      }),
    },
    invitation: {
      findMany: jest.fn(({ where }: { where: { email: string; status: string } }) =>
        Promise.resolve(invitations.filter((invitation) => invitation.email === where.email && invitation.status === where.status)),
      ),
      findUnique: jest.fn((query: { where: { id: string } }) => Promise.resolve(findInvitation(query))),
      findUniqueOrThrow: jest.fn((query: { where: { id: string } }) => Promise.resolve(findInvitation(query)!)),
    },
    resident: { findFirst: jest.fn(() => Promise.resolve(null)) },
    organizationRole: { findMany: jest.fn(() => Promise.resolve([])) },
    member: { update: jest.fn(() => Promise.resolve({})) },
    auditEvent: {
      create: jest.fn(({ data }: { data: (typeof auditEvents)[number] }) => {
        auditEvents.push(data);
        return Promise.resolve(data);
      }),
      findFirst: jest.fn(({ where }: { where: { organizationId: string; actorUserId: string; action: AuditAction } }) =>
        Promise.resolve(
          auditEvents.find(
            (event) =>
              event.organizationId === where.organizationId &&
              event.actorUserId === where.actorUserId &&
              event.action === where.action,
          ) ?? null,
        ),
      ),
    },
  };

  /** Better Auth's accept: the invitation becomes a membership. */
  const organizationAuth = {
    runInTransaction: jest.fn((_organizationId: string, fn: (tx: unknown) => Promise<unknown>) => fn(db)),
    acceptInvitation: jest.fn((userId: string, invitationId: string) => {
      const invitation = invitations.find((candidate) => candidate.id === invitationId)!;
      invitation.status = 'accepted';
      const member: FakeMember = {
        id: `member-${members.length + 1}`,
        userId,
        organizationId: invitation.organizationId,
        role: invitation.role ?? 'member',
        status: MemberStatus.ACTIVE,
        createdAt: new Date(),
      };
      members.push(member);
      return Promise.resolve({ id: member.id, role: member.role });
    }),
  };

  return { db, organizationAuth, users, accounts, members, invitations, auditEvents };
}

function setup() {
  const fake = fakeDatabase();
  Object.assign(jest.requireMock<{ prisma: object }>('../database/prisma.client').prisma, fake.db);
  registerGoogleOrgAuth(() => fake.organizationAuth as never);

  const invite = (overrides: Partial<FakeInvitation> = {}) => {
    const invitation: FakeInvitation = {
      id: `0b7e9c1d-2f3a-4b5c-8d6e-7f8091a2b3c${fake.invitations.length}`,
      organizationId: ORG,
      email: 'grace@example.com',
      role: 'member',
      status: 'pending',
      expiresAt: new Date(Date.now() + 7 * DAY_MS),
      propertyIds: [],
      ...overrides,
    };
    fake.invitations.push(invitation);
    return { invitation, token: createInvitationToken(invitation) };
  };

  /** The callback after Google answered for `email`, carrying the invite page's token in the OAuth state. */
  const callbackFor = (token: string) => {
    mockedContext.mockResolvedValue({ path: '/callback/:id', params: { id: 'google' } } as never);
    mockedState.mockResolvedValue({ callbackURL: 'http://localhost:4200/dashboard', invitationToken: token } as never);
    rememberGoogleProfile({ emailVerified: true });
  };

  /** What Better Auth writes once the user guard lets a new Google user through. */
  const createGoogleUser = async (email: string) => {
    const guarded = await googleGuards.guardGoogleUserCreate({ email, name: 'Grace Hopper', emailVerified: true });
    const user: FakeUser = { id: `user-${fake.users.length + 1}`, name: guarded.data.name, email: guarded.data.email };
    fake.users.push(user);
    if ((await googleGuards.guardGoogleAccountCreate({ providerId: 'google', userId: user.id })) !== false) {
      fake.accounts.push({ userId: user.id, providerId: 'google', createdAt: new Date() });
    }
    return user;
  };

  return { ...fake, invite, callbackFor, createGoogleUser };
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected a refusal');
}

describe('Google sign-in through the OAuth callback', () => {
  beforeEach(() => jest.clearAllMocks());

  it('recognizes the callback by its route template and provider', () => {
    expect(isGoogleAuthRequest({ path: '/callback/:id', params: { id: 'google' } })).toBe(true);
    expect(isGoogleAuthRequest({ path: '/callback/:id', params: { id: 'github' } })).toBe(false);
    expect(isGoogleAuthRequest({ path: '/sign-in/social', body: { provider: 'google' } })).toBe(true);
    expect(isGoogleAuthRequest({ path: '/sign-in/email', body: { provider: 'google' } })).toBe(false);
    expect(isGoogleAuthRequest(null)).toBe(false);
  });

  it('accepts the invitation when the Google email matches it, and opens that organization', async () => {
    const { invite, callbackFor, createGoogleUser, invitations, members, auditEvents, accounts } = setup();
    const { token } = invite();
    callbackFor(token);

    const grace = await createGoogleUser('Grace@Example.com');

    await expect(googleGuards.finishGoogleSignIn({ userId: grace.id })).resolves.toBe(ORG);
    expect(invitations[0].status).toBe('accepted');
    expect(members).toEqual([expect.objectContaining({ userId: grace.id, organizationId: ORG, role: 'member' })]);
    expect(accounts).toEqual([expect.objectContaining({ userId: grace.id, providerId: 'google' })]);
    expect(auditEvents.map((event) => event.action)).toEqual([
      AuditAction.INVITATION_ACCEPTED,
      AuditAction.GOOGLE_ACCOUNT_LINKED,
    ]);
  });

  it('refuses a Google email that does not match the invitation, before any account exists', async () => {
    const { invite, callbackFor, users, invitations } = setup();
    const { token } = invite();
    callbackFor(token);

    await expect(
      refusal(() => googleGuards.guardGoogleUserCreate({ email: 'someone.else@example.com', name: 'Eve', emailVerified: true })),
    ).resolves.toBe(GOOGLE_SIGN_IN_ERROR.inviteEmailMismatch);
    expect(users).toEqual([]);
    expect(invitations[0].status).toBe('pending');
  });

  it('leaves no user behind when the invitation is revoked before the sign-in finishes', async () => {
    const { invite, callbackFor, createGoogleUser, users, accounts, members } = setup();
    const { invitation, token } = invite();
    callbackFor(token);
    const grace = await createGoogleUser('grace@example.com');

    invitation.status = 'canceled';

    await expect(refusal(() => googleGuards.finishGoogleSignIn({ userId: grace.id }))).resolves.toBe(
      GOOGLE_SIGN_IN_ERROR.inviteRevoked,
    );
    expect(users).toEqual([]);
    expect(accounts).toEqual([]);
    expect(members).toEqual([]);
  });

  it('sends a failed accept back to the invite page, and leaves no user behind', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { invite, callbackFor, createGoogleUser, users, accounts, organizationAuth } = setup();
    const { token } = invite();
    callbackFor(token);
    const grace = await createGoogleUser('grace@example.com');
    organizationAuth.acceptInvitation.mockRejectedValueOnce(new Error('database went away'));

    await expect(refusal(() => googleGuards.finishGoogleSignIn({ userId: grace.id }))).resolves.toBe(
      GOOGLE_SIGN_IN_ERROR.inviteNotFinished,
    );
    expect(users).toEqual([]);
    expect(accounts).toEqual([]);
  });

  it('keeps an existing account and its password when its Google sign-in is refused', async () => {
    const { invite, callbackFor, users, accounts } = setup();
    const { invitation, token } = invite({ status: 'rejected' });
    const ada: FakeUser = { id: 'user-ada', name: 'Ada', email: invitation.email };
    users.push(ada);
    accounts.push({ userId: ada.id, providerId: 'credential', createdAt: new Date(Date.now() - DAY_MS) });
    callbackFor(token);

    accounts.push({ userId: ada.id, providerId: 'google', createdAt: new Date() });
    await expect(refusal(() => googleGuards.finishGoogleSignIn({ userId: ada.id }))).resolves.toBe(
      GOOGLE_SIGN_IN_ERROR.inviteDeclined,
    );
    expect(users).toEqual([ada]);
    expect(accounts).toEqual([expect.objectContaining({ userId: ada.id, providerId: 'credential' })]);
  });
});
