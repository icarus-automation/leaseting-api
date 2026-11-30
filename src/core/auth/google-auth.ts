import { AsyncLocalStorage } from 'node:async_hooks';

import { getCurrentAuthContext } from '@better-auth/core/context';
import { ConflictException, Logger } from '@nestjs/common';
import { AuditAction, AuditTargetType, MemberStatus, Prisma } from '@prisma/client';
import { APIError, getOAuthState } from 'better-auth/api';

import { normalizeEmail } from '../../common/utils/email.util';
import { normalizePersonName } from '../../common/utils/person-name.util';
import { AuditEventsService } from '../../modules/audit-events/audit-events.service';
import {
  INVITATION_ROLE_MESSAGES,
  applyInvitedPropertyAccess,
  assertInvitedRoleUsable,
} from '../../modules/members/invitation-acceptance';
import { STAFF_EMAIL_MESSAGES, assertEmailCanJoinAsStaff } from '../../modules/members/member-records';
import { env } from '../config/env.config';
import { prisma } from '../database/prisma.client';
import { findCustomRoles, roleNameOf } from './custom-roles';
import { GoogleConfig, isGoogleSignInEnabled } from './google-config';
import { isInvitationTokenValid, readInvitationId } from './invitation-token';
import { isDedicatedAppRole } from './organization-roles';
import {
  GOOGLE_SIGN_IN_ERROR,
  GoogleInvitationFact,
  GoogleSignInFacts,
  decideGoogleSignIn,
} from './google-sign-in';

/**
 * Database hooks are separate calls, so `run` would end before the session hook.
 * `enterWith` keeps this request's start and Google profile visible to the later hook.
 * The accept-invitation flag is a different store and is scoped with `run`.
 */
const requestState = new AsyncLocalStorage<{ startedAt: Date; emailVerified?: boolean }>();

const googleAuthLogger = new Logger('GoogleSignIn');

interface GoogleOrganizationAuth {
  runInTransaction<T>(organizationId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
  acceptInvitation(userId: string, invitationId: string): Promise<{ id: string; role: string }>;
}

let organizationAuthFactory: ((client: typeof prisma) => GoogleOrganizationAuth) | undefined;

/** Called from the organization auth service once that module has finished loading. */
export function registerGoogleOrgAuth(factory: (client: typeof prisma) => GoogleOrganizationAuth): void {
  organizationAuthFactory = factory;
}

function organizationAuth(): GoogleOrganizationAuth {
  if (!organizationAuthFactory) {
    throw new Error('Google sign-in cannot accept invitations before the members module loads');
  }
  return organizationAuthFactory(prisma);
}

export function rememberGoogleProfile(profile: { emailVerified: boolean }): void {
  const current = requestState.getStore();
  requestState.enterWith({ startedAt: current?.startedAt ?? new Date(), emailVerified: profile.emailVerified });
}

function requestStartedAt(now: Date): Date {
  const current = requestState.getStore();
  if (current) return current.startedAt;
  requestState.enterWith({ startedAt: now });
  return now;
}

export interface GoogleUserRecord {
  id: string;
  name: string;
  email: string;
  memberships: GoogleSignInFacts['memberships'];
  hasCredential: boolean;
  hasGoogle: boolean;
  /** Newest Google account row, when one exists. Older than this request means a replay. */
  googleLinkedAt: Date | null;
}

export interface InvitationCompletion {
  outcome: 'accepted' | 'already-member';
  memberId: string;
  role: string;
}

export interface GoogleAuthStore {
  now(): Date;
  googleEmailVerified(): boolean | null;
  isGoogleRequest(): Promise<boolean>;
  readTokenSources(): Promise<{ state: string | null; body: string | null }>;
  loadUserById(id: string): Promise<GoogleUserRecord | null>;
  loadUserByEmail(email: string): Promise<GoogleUserRecord | null>;
  listInvitationsForEmail(email: string): Promise<GoogleInvitationFact[]>;
  loadInvitation(id: string): Promise<GoogleInvitationFact | null>;
  signatureValid(token: string, invitation: GoogleInvitationFact): boolean;
  /**
   * Undoes a refused sign-in: drops the Google accounts this request linked,
   * then the user itself if that leaves it with no accounts and no
   * memberships. Such a row could never sign in, and its mere presence would
   * make the invite page ask for a password that does not exist.
   */
  discardGoogleSignIn(userId: string, since: Date): Promise<void>;
  completeInvitation(input: {
    userId: string;
    invitationId: string;
    organizationId: string;
    email: string;
    isNewAccount: boolean;
  }): Promise<InvitationCompletion>;
  recordGoogleLink(input: {
    userId: string;
    organizationId: string;
    memberId: string;
    name: string;
    email: string;
  }): Promise<void>;
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function tokenFromState(stored: unknown): string | null {
  if (!stored || typeof stored !== 'object') return null;
  if ('invitationToken' in stored) {
    const direct = stringField(stored.invitationToken);
    if (direct) return direct;
  }
  if ('additionalData' in stored) return tokenFromState(stored.additionalData);
  return null;
}

async function tokenFact(store: GoogleAuthStore): Promise<GoogleSignInFacts['token']> {
  const sources = await store.readTokenSources();
  const conflict = sources.state !== null && sources.body !== null && sources.state !== sources.body;
  const raw = sources.state ?? sources.body;
  if (!raw && !conflict) return { present: false };
  if (conflict || !raw) {
    return { present: true, sourcesDisagree: true, invitation: null, signatureValid: false };
  }
  const id = readInvitationId(raw);
  const invitation = id ? await store.loadInvitation(id) : null;
  return {
    present: true,
    sourcesDisagree: false,
    invitation,
    signatureValid: invitation ? store.signatureValid(raw, invitation) : false,
  };
}

function verifiedEmail(store: GoogleAuthStore, user: GoogleUserRecord | null): boolean {
  const stashed = store.googleEmailVerified();
  if (stashed !== null) return stashed;
  const linkedAt = user?.googleLinkedAt;
  if (!linkedAt) return false;
  return linkedAt.getTime() < requestStartedAt(store.now()).getTime();
}

async function factsFor(
  store: GoogleAuthStore,
  input: { email: string; userId?: string },
): Promise<{ facts: GoogleSignInFacts; user: GoogleUserRecord | null }> {
  const user = input.userId ? await store.loadUserById(input.userId) : await store.loadUserByEmail(normalizeEmail(input.email));
  const email = normalizeEmail(user?.email || input.email);
  const invitationsForEmail = email ? await store.listInvitationsForEmail(email) : [];
  return {
    user,
    facts: {
      email,
      emailVerified: verifiedEmail(store, user),
      memberships: user?.memberships ?? [],
      invitationsForEmail,
      token: await tokenFact(store),
      now: store.now(),
    },
  };
}

function refuse(message: string): never {
  throw new APIError('FORBIDDEN', { message, code: message.replaceAll(' ', '_') });
}

export function createGoogleGuards(store: GoogleAuthStore) {
  return {
    async guardGoogleUserCreate<T extends { email: string; name: string; emailVerified: boolean }>(user: T): Promise<{ data: T }> {
      requestStartedAt(store.now());
      const { facts } = await factsFor(store, { email: user.email });
      facts.emailVerified = store.googleEmailVerified() ?? user.emailVerified;
      const decision = decideGoogleSignIn(facts);
      if (decision.kind === 'accept-invitation') {
        const email = normalizeEmail(user.email);
        const name = normalizePersonName(user.name) || email.split('@')[0] || email;
        return { data: { ...user, email, emailVerified: true, name } };
      }
      refuse(decision.kind === 'refuse' ? decision.message : GOOGLE_SIGN_IN_ERROR.noAccess);
    },

    async guardGoogleAccountCreate(account: { providerId: string; userId: string }): Promise<false | void> {
      if (account.providerId !== 'google') return;
      requestStartedAt(store.now());
      const { facts } = await factsFor(store, { email: '', userId: account.userId });
      const decision = decideGoogleSignIn(facts);
      // False stops the row. A throw here is replaced with "unable to link account",
      // so the session hook is what surfaces the message.
      if (decision.kind === 'refuse') return false;
    },

    async finishGoogleSignIn(session: { userId: string }): Promise<string | undefined> {
      if (!(await store.isGoogleRequest())) return;
      requestStartedAt(store.now());
      const { facts, user } = await factsFor(store, { email: '', userId: session.userId });
      const decision = decideGoogleSignIn(facts);
      if (decision.kind === 'refuse') {
        await store.discardGoogleSignIn(session.userId, requestStartedAt(store.now()));
        refuse(decision.message);
      }
      if (!user) refuse(GOOGLE_SIGN_IN_ERROR.noAccess);

      if (decision.kind === 'accept-invitation') {
        let completion: InvitationCompletion;
        try {
          completion = await store.completeInvitation({
            userId: user.id,
            invitationId: decision.invitationId,
            organizationId: decision.organizationId,
            email: normalizeEmail(user.email),
            isNewAccount: !user.hasCredential && user.memberships.length === 0,
          });
        } catch (error) {
          // The accept rolled back, so nothing joined: undo the account this request made too.
          await store.discardGoogleSignIn(user.id, requestStartedAt(store.now()));
          if (error instanceof APIError) throw error;
          // Anything else would strand the browser on the API's error page instead of the invite.
          googleAuthLogger.error(
            `Google sign-in could not accept invitation ${decision.invitationId}`,
            error instanceof Error ? error.stack : String(error),
          );
          refuse(GOOGLE_SIGN_IN_ERROR.inviteNotFinished);
        }
        const memberId = completion.memberId;
        await store.recordGoogleLink({
          userId: user.id,
          organizationId: decision.organizationId,
          memberId,
          name: user.name,
          email: user.email,
        });
        return decision.organizationId;
      }

      const staff = user.memberships
        .filter((membership) => membership.status === MemberStatus.ACTIVE && !isDedicatedAppRole(membership.role))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
      const target = staff[0];
      if (target && user.hasGoogle) {
        await store.recordGoogleLink({
          userId: user.id,
          organizationId: target.organizationId,
          memberId: target.id,
          name: user.name,
          email: user.email,
        });
      }
      return undefined;
    },
  };
}

function decodeGoogleIdToken(idToken: string | undefined): { emailVerified: boolean; email: string; name: string; id: string; image?: string } | null {
  if (!idToken) return null;
  const payload = idToken.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    const email = stringField(claims.email) ?? '';
    const id = stringField(claims.sub) ?? '';
    const image = stringField(claims.picture);
    if (!email || !id) return null;
    return {
      id,
      email,
      name: stringField(claims.name) ?? '',
      emailVerified: claims.email_verified === true,
      ...(image ? { image } : {}),
    };
  } catch {
    return null;
  }
}

export function googleSocialProviders(config: GoogleConfig) {
  if (!isGoogleSignInEnabled(config)) return undefined;
  const { GOOGLE_CLIENT_ID: clientId = '', GOOGLE_CLIENT_SECRET: clientSecret = '' } = config;
  return {
    google: {
      clientId,
      clientSecret,
      getUserInfo: (token: { idToken?: string | null }) => {
        const profile = decodeGoogleIdToken(token.idToken ?? undefined);
        if (!profile) return Promise.resolve(null);
        rememberGoogleProfile(profile);
        return Promise.resolve({ user: profile, data: profile });
      },
    },
  };
}

const USER_WITH_ACCESS = {
  id: true,
  name: true,
  email: true,
  members: { select: { id: true, organizationId: true, role: true, status: true, createdAt: true } },
  accounts: { select: { providerId: true, createdAt: true } },
} satisfies Prisma.UserSelect;

function toUser(row: Prisma.UserGetPayload<{ select: typeof USER_WITH_ACCESS }>): GoogleUserRecord {
  const googleAccounts = row.accounts.filter((account) => account.providerId === 'google');
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    memberships: row.members,
    hasCredential: row.accounts.some((account) => account.providerId === 'credential'),
    hasGoogle: googleAccounts.length > 0,
    googleLinkedAt: googleAccounts.reduce<Date | null>(
      (latest, account) => (!latest || account.createdAt > latest ? account.createdAt : latest),
      null,
    ),
  };
}

const INVITATION_FACT = {
  id: true,
  organizationId: true,
  email: true,
  role: true,
  status: true,
  expiresAt: true,
} satisfies Prisma.InvitationSelect;

async function readTokenSources(): Promise<{ state: string | null; body: string | null }> {
  let state: string | null = null;
  try {
    state = tokenFromState(await getOAuthState());
  } catch {
    state = null;
  }
  const ctx = await getCurrentAuthContext().catch(() => null);
  const body = ctx?.body as { additionalData?: { invitationToken?: unknown } } | undefined;
  return { state, body: stringField(body?.additionalData?.invitationToken) };
}

const GOOGLE_PROVIDER_ID = 'google';

/**
 * True for the requests that finish a Google sign-in: the OAuth callback and
 * an id-token sign-in. Better Auth names the callback by its route template,
 * `/callback/:id`, with the provider in `params.id`, not by `/callback/google`.
 */
export function isGoogleAuthRequest(ctx: { path?: string; params?: unknown; body?: unknown } | null): boolean {
  const path = ctx?.path ?? '';
  if (!path) return false;
  if (path.endsWith('/callback/:id')) {
    const params = ctx?.params as { id?: unknown } | undefined;
    return params?.id === GOOGLE_PROVIDER_ID;
  }
  if (path.endsWith(`/callback/${GOOGLE_PROVIDER_ID}`)) return true;
  const body = ctx?.body as { provider?: unknown } | undefined;
  return path.endsWith('/sign-in/social') && body?.provider === GOOGLE_PROVIDER_ID;
}

async function isGoogleRequest(): Promise<boolean> {
  return isGoogleAuthRequest(await getCurrentAuthContext().catch(() => null));
}

const isForeignKeyViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';

function messageOf(error: ConflictException): string {
  const body = error.getResponse();
  if (typeof body === 'string') return body;
  if (typeof body === 'object' && body && 'message' in body && typeof body.message === 'string') {
    return body.message;
  }
  return error.message;
}

export const googleGuards = createGoogleGuards({
  now: () => new Date(),
  googleEmailVerified: () => requestState.getStore()?.emailVerified ?? null,
  isGoogleRequest,
  readTokenSources,
  async loadUserById(id) {
    const row = await prisma.user.findUnique({ where: { id }, select: USER_WITH_ACCESS });
    return row ? toUser(row) : null;
  },
  async loadUserByEmail(email) {
    const row = await prisma.user.findUnique({ where: { email }, select: USER_WITH_ACCESS });
    return row ? toUser(row) : null;
  },
  async listInvitationsForEmail(email) {
    return prisma.invitation.findMany({
      where: { email, status: 'pending' },
      select: INVITATION_FACT,
    });
  },
  async loadInvitation(id) {
    return prisma.invitation.findUnique({ where: { id }, select: INVITATION_FACT });
  },
  signatureValid: (token, invitation) => isInvitationTokenValid(token, invitation),
  async discardGoogleSignIn(userId, since) {
    await prisma.account.deleteMany({
      where: { userId, providerId: GOOGLE_PROVIDER_ID, createdAt: { gte: since } },
    });
    try {
      await prisma.user.deleteMany({ where: { id: userId, accounts: { none: {} }, members: { none: {} } } });
    } catch (error) {
      // A row something else still points at stays; the refusal itself must still go out.
      if (!isForeignKeyViolation(error)) throw error;
      googleAuthLogger.warn(`Kept user ${userId} after a refused Google sign-in: other records still refer to it.`);
    }
  },
  async completeInvitation(input) {
    const invitations = organizationAuth();
    const audit = new AuditEventsService({} as ConstructorParameters<typeof AuditEventsService>[0]);
    try {
      return await invitations.runInTransaction(input.organizationId, async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${input.userId} FOR UPDATE`;
        await assertEmailCanJoinAsStaff(tx, input.organizationId, input.email);
        const invited = await tx.invitation.findUniqueOrThrow({
          where: { id: input.invitationId },
          select: { role: true, propertyIds: true },
        });
        await assertInvitedRoleUsable(tx, input.organizationId, invited.role ?? '');
        const member = await invitations.acceptInvitation(input.userId, input.invitationId);
        await applyInvitedPropertyAccess(tx, member.id, invited.propertyIds);
        const roleName = roleNameOf(member.role, await findCustomRoles(tx, input.organizationId, [member.role]));
        const actor = await tx.user.findUniqueOrThrow({
          where: { id: input.userId },
          select: { id: true, name: true, email: true },
        });
        await audit.record(tx, {
          organizationId: input.organizationId,
          action: AuditAction.INVITATION_ACCEPTED,
          actor,
          target: { type: AuditTargetType.MEMBER, id: member.id, label: `${actor.name} <${actor.email}>` },
          before: { invitationId: input.invitationId, status: 'pending' },
          after: {
            status: 'accepted',
            role: member.role,
            roleName,
            isNewAccount: input.isNewAccount,
            propertyIds: invited.propertyIds,
          },
        });
        return { outcome: 'accepted' as const, memberId: member.id, role: member.role };
      });
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      const message = messageOf(error);
      if (Object.values<string>(INVITATION_ROLE_MESSAGES).includes(message)) {
        refuse(GOOGLE_SIGN_IN_ERROR.inviteRoleUnavailable);
      }
      if (message === STAFF_EMAIL_MESSAGES.alreadyMember) {
        const member = await prisma.member.findFirst({
          where: { userId: input.userId, organizationId: input.organizationId, status: MemberStatus.ACTIVE },
          select: { id: true, role: true },
        });
        if (!member) refuse(GOOGLE_SIGN_IN_ERROR.inviteAlreadyAccepted);
        return { outcome: 'already-member', memberId: member.id, role: member.role };
      }
      if (message === STAFF_EMAIL_MESSAGES.deactivatedMember) refuse(GOOGLE_SIGN_IN_ERROR.deactivated);
      refuse(GOOGLE_SIGN_IN_ERROR.notStaff);
    }
  },
  async recordGoogleLink(input) {
    const invitations = organizationAuth();
    const audit = new AuditEventsService({} as ConstructorParameters<typeof AuditEventsService>[0]);
    await invitations.runInTransaction(input.organizationId, async (tx) => {
      const existing = await tx.auditEvent.findFirst({
        where: { organizationId: input.organizationId, actorUserId: input.userId, action: AuditAction.GOOGLE_ACCOUNT_LINKED },
        select: { id: true },
      });
      if (existing) return;
      const google = await tx.account.findFirst({
        where: { userId: input.userId, providerId: 'google' },
        select: { id: true },
      });
      if (!google) return;
      await audit.record(tx, {
        organizationId: input.organizationId,
        action: AuditAction.GOOGLE_ACCOUNT_LINKED,
        actor: { id: input.userId, name: input.name, email: input.email },
        target: { type: AuditTargetType.MEMBER, id: input.memberId, label: `${input.name} <${input.email}>` },
        after: { providerId: 'google' },
      });
    });
  },
});

/** Fills a missing staff redirect. A URL the client sent is kept. */
export function fillGoogleRedirects(body: { provider?: string; callbackURL?: string; errorCallbackURL?: string } | undefined): void {
  if (body?.provider !== 'google') return;
  if (!body.callbackURL) body.callbackURL = env.STAFF_APP_URL;
  if (!body.errorCallbackURL) body.errorCallbackURL = env.STAFF_APP_URL;
}
