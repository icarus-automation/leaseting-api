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

jest.mock('@better-auth/core/context', () => ({
  getCurrentAuthContext: jest.fn(),
}));

import { MemberStatus } from '@prisma/client';

import { env } from '../config/env.config';
import { createGoogleGuards, fillGoogleRedirects, googleSocialProviders, GoogleAuthStore, GoogleUserRecord } from './google-auth';
import { GOOGLE_SIGN_IN_ERROR } from './google-sign-in';

const NOW = new Date('2026-10-30T12:00:00.000Z');
const UNEXPIRED = new Date('2026-11-06T12:00:00.000Z');

function person(overrides: Partial<GoogleUserRecord> = {}): GoogleUserRecord {
  return {
    id: 'user-1',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    memberships: [],
    hasCredential: false,
    hasGoogle: false,
    googleLinkedAt: null,
    ...overrides,
  };
}

function invite() {
  return {
    id: 'invite-1',
    organizationId: 'org-1',
    email: 'ada@example.com',
    role: 'member',
    status: 'pending',
    expiresAt: UNEXPIRED,
  };
}

function harness(overrides: Partial<GoogleAuthStore> = {}) {
  const calls = {
    loaded: 0,
    completed: [] as unknown[],
    linked: [] as unknown[],
    deleted: [] as string[],
  };
  const store: GoogleAuthStore = {
    now: () => NOW,
    googleEmailVerified: () => true,
    isGoogleRequest: () => Promise.resolve(true),
    readTokenSources: () => Promise.resolve({ state: null, body: null }),
    loadUserById: () => {
      calls.loaded += 1;
      return Promise.resolve(null);
    },
    loadUserByEmail: () => {
      calls.loaded += 1;
      return Promise.resolve(null);
    },
    listInvitationsForEmail: () => Promise.resolve([]),
    loadInvitation: () => Promise.resolve(null),
    signatureValid: () => true,
    deleteGoogleAccountsSince: (userId) => {
      calls.deleted.push(userId);
      return Promise.resolve();
    },
    completeInvitation: (input) => {
      calls.completed.push(input);
      return Promise.resolve({ outcome: 'accepted' as const, memberId: 'member-new', role: 'member' });
    },
    recordGoogleLink: (input) => {
      calls.linked.push(input);
      return Promise.resolve();
    },
    ...overrides,
  };
  return { guards: createGoogleGuards(store), calls };
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected a refusal');
}

describe('google sign-in guards', () => {
  it('lets an invited email through and accepts the invitation on the session', async () => {
    const ada = person();
    const { guards, calls } = harness({
      loadUserByEmail: () => Promise.resolve(ada),
      loadUserById: () => Promise.resolve(ada),
      readTokenSources: () => Promise.resolve({ state: 'invite-1.sig', body: null }),
      loadInvitation: () => Promise.resolve(invite()),
    });

    const created = await guards.guardGoogleUserCreate({
      email: ' Ada@Example.com ',
      name: 'Ada',
      emailVerified: true,
    });
    expect(created.data).toMatchObject({ email: 'ada@example.com', emailVerified: true, name: 'Ada' });

    await expect(guards.finishGoogleSignIn({ userId: ada.id })).resolves.toBe('org-1');
    expect(calls.completed).toEqual([
      expect.objectContaining({ invitationId: 'invite-1', organizationId: 'org-1', isNewAccount: true }),
    ]);
    expect(calls.linked).toEqual([
      expect.objectContaining({ organizationId: 'org-1', memberId: 'member-new', userId: ada.id }),
    ]);
  });

  it('rejects a Google email that does not match the invitation', async () => {
    const { guards, calls } = harness({
      readTokenSources: () => Promise.resolve({ state: null, body: 'invite-1.sig' }),
      loadInvitation: () => Promise.resolve(invite()),
    });

    await expect(
      refusal(() => guards.guardGoogleUserCreate({ email: 'other@example.com', name: 'Other', emailVerified: true })),
    ).resolves.toBe(GOOGLE_SIGN_IN_ERROR.inviteEmailMismatch);
    expect(calls.completed).toHaveLength(0);
  });

  it('refuses an unknown email before any account is created', async () => {
    const { guards, calls } = harness();

    await expect(
      refusal(() => guards.guardGoogleUserCreate({ email: 'nobody@example.com', name: 'Nobody', emailVerified: true })),
    ).resolves.toBe(GOOGLE_SIGN_IN_ERROR.noAccess);
    expect(calls.completed).toHaveLength(0);
    expect(calls.linked).toHaveLength(0);
  });

  it.each(['resident', 'parking_attendant'])('rejects a %s email and does not keep a Google account', async (role) => {
    const ada = person({
      memberships: [
        {
          id: 'member-1',
          organizationId: 'org-1',
          role,
          status: MemberStatus.ACTIVE,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ],
    });
    const { guards, calls } = harness({
      loadUserById: () => Promise.resolve(ada),
    });

    await expect(guards.guardGoogleAccountCreate({ providerId: 'google', userId: ada.id })).resolves.toBe(false);
    await expect(refusal(() => guards.finishGoogleSignIn({ userId: ada.id }))).resolves.toBe(GOOGLE_SIGN_IN_ERROR.notStaff);
    expect(calls.deleted).toEqual([ada.id]);
    expect(calls.linked).toHaveLength(0);
  });

  it('blocks a deactivated member after Google sign-in', async () => {
    const ada = person({
      memberships: [
        {
          id: 'member-1',
          organizationId: 'org-1',
          role: 'admin',
          status: MemberStatus.DEACTIVATED,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ],
    });
    const { guards, calls } = harness({ loadUserById: () => Promise.resolve(ada) });

    await expect(refusal(() => guards.finishGoogleSignIn({ userId: ada.id }))).resolves.toBe(GOOGLE_SIGN_IN_ERROR.deactivated);
    expect(calls.deleted).toEqual([ada.id]);
    expect(calls.completed).toHaveLength(0);
  });

  it('links Google onto an existing password user and does not open a second account', async () => {
    const ada = person({
      hasCredential: true,
      hasGoogle: true,
      memberships: [
        {
          id: 'member-1',
          organizationId: 'org-1',
          role: 'member',
          status: MemberStatus.ACTIVE,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ],
    });
    const { guards, calls } = harness({ loadUserById: () => Promise.resolve(ada) });

    await expect(guards.guardGoogleAccountCreate({ providerId: 'google', userId: ada.id })).resolves.toBeUndefined();
    await expect(guards.finishGoogleSignIn({ userId: ada.id })).resolves.toBeUndefined();
    expect(calls.completed).toHaveLength(0);
    expect(calls.linked).toEqual([expect.objectContaining({ memberId: 'member-1', organizationId: 'org-1' })]);
  });

  it('leaves a credential account and a non-Google session alone', async () => {
    const { guards, calls } = harness({ isGoogleRequest: () => Promise.resolve(false) });

    await expect(guards.guardGoogleAccountCreate({ providerId: 'credential', userId: 'user-1' })).resolves.toBeUndefined();
    await expect(guards.finishGoogleSignIn({ userId: 'user-1' })).resolves.toBeUndefined();
    expect(calls.loaded).toBe(0);
  });
});

describe('google provider config', () => {
  it('is absent unless both secrets are set', () => {
    expect(googleSocialProviders({})).toBeUndefined();
    expect(googleSocialProviders({ GOOGLE_CLIENT_ID: 'id' })).toBeUndefined();
    expect(googleSocialProviders({ GOOGLE_CLIENT_SECRET: 'secret' })).toBeUndefined();
    expect(googleSocialProviders({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' })?.google.clientId).toBe('id');
  });

  it('reads email_verified from the Google id token', async () => {
    const providers = googleSocialProviders({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
    const payload = Buffer.from(JSON.stringify({
      sub: 'google-1',
      email: 'ada@example.com',
      email_verified: true,
      name: 'Ada',
    })).toString('base64url');

    const info = await providers?.google.getUserInfo({ idToken: `header.${payload}.sig` });
    expect(info?.user).toMatchObject({ email: 'ada@example.com', emailVerified: true, id: 'google-1' });
  });

  it('fills only a missing Google redirect with the staff app', () => {
    const missing = { provider: 'google' as const };
    fillGoogleRedirects(missing);
    expect(missing).toEqual({ provider: 'google', callbackURL: env.STAFF_APP_URL, errorCallbackURL: env.STAFF_APP_URL });

    const kept = { provider: 'google', callbackURL: 'https://app.example.com/back', errorCallbackURL: 'https://app.example.com/err' };
    fillGoogleRedirects(kept);
    expect(kept.callbackURL).toBe('https://app.example.com/back');

    const email = { provider: 'credential' };
    fillGoogleRedirects(email);
    expect(email).toEqual({ provider: 'credential' });
  });
});
