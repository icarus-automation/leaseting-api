import { expo } from '@better-auth/expo';
import { MemberStatus } from '@prisma/client';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { admin, bearer, organization } from 'better-auth/plugins';

import { normalizePersonName } from '../../common/utils/person-name.util';
import { env } from '../config/env.config';
import { prisma } from '../database/prisma.client';
import { isAcceptInvitationSession } from './accept-invitation-session';
import { fillGoogleRedirects, googleGuards, googleSocialProviders } from './google-auth';
import { sendInvitationEmail } from './invitation-email.hook';
import { DEACTIVATED_MEMBER_MESSAGE, INVITATION_LIFETIME_SECONDS } from './organization-roles';
import { RESET_PASSWORD_EXPIRES_IN_SECONDS, deliverPasswordReset } from './request-password-reset';
import { pinSessionData } from './session-pin';
import { ORGANIZATION_ROLES, organizationAc } from './permissions';

const isProduction = env.NODE_ENV === 'production';
const google = googleSocialProviders(env);

const trustedOrigins = [
  ...env.CORS_ALLOWED_ORIGINS,
  `${env.MOBILE_APP_SCHEME}://`,
  ...(env.NODE_ENV === 'development'
    ? ['exp://', 'exp://**', 'http://localhost:*', 'http://127.0.0.1:*']
    : []),
];

// Membership and invitation changes go through MembersService and
// InvitationsService, which enforce the owner/admin safeguards and write the
// audit log. They call these endpoints server-side through `auth.api`;
// disabledPaths only closes them to HTTP clients, which could otherwise skip
// both.
//
// Custom roles go through RolesService, which validates codes against the
// catalog and writes the role and its audit event in one transaction. It
// writes the dynamic access control rows itself: Better Auth's role endpoints
// write through its base adapter, outside the transaction OrganizationAuthService
// binds, so they stay closed to everyone.
const SERVICE_ONLY_ORGANIZATION_PATHS = [
  '/organization/invite-member',
  '/organization/cancel-invitation',
  '/organization/accept-invitation',
  '/organization/reject-invitation',
  '/organization/update-member-role',
  '/organization/remove-member',
  '/organization/leave',
  '/organization/create-role',
  '/organization/update-role',
  '/organization/delete-role',
  '/organization/list-roles',
  '/organization/get-role',
];

// Residents and parking attendants are members too, so Better Auth's default
// cap of 100 members would block staff invites in an ordinary portfolio.
const MEMBERSHIP_LIMIT = Number.MAX_SAFE_INTEGER;

// A deactivated member keeps their row but must not be able to switch back
// into that organization. The permission guard would refuse every call there
// anyway; this turns the switch itself away with a reason.
const prepareAuthRequest = createAuthMiddleware(async (ctx) => {
  fillGoogleRedirects(ctx.body as { provider?: string; callbackURL?: string; errorCallbackURL?: string } | undefined);

  if (ctx.path !== '/organization/set-active') return;

  const body = (ctx.body ?? {}) as { organizationId?: string | null; organizationSlug?: string };
  if (!body.organizationId && !body.organizationSlug) return;

  const session = await getSessionFromCtx(ctx);
  if (!session) return;

  const membership = await prisma.member.findFirst({
    where: {
      userId: session.user.id,
      ...(body.organizationId
        ? { organizationId: body.organizationId }
        : { organization: { slug: body.organizationSlug } }),
    },
    select: { status: true },
  });
  if (membership?.status === MemberStatus.DEACTIVATED) {
    throw new APIError('FORBIDDEN', { message: DEACTIVATED_MEMBER_MESSAGE });
  }
});

// admin plugin       -> system-level role on user.role ('admin' = platform super admin, gates
//                         the @Roles(['admin']) internal onboarding endpoints).
// organization plugin  -> membership/roles on `members`; role permissions come from permissions.ts.
//                         Dynamic access control adds each organization's custom roles
//                         (`organization_roles`), so Better Auth's own checks, including the
//                         role a member update may set, see them too.
export const auth = betterAuth({
  baseURL: env.APP_URL,
  basePath: '/api/v1/auth',

  database: prismaAdapter(prisma, { provider: 'postgresql' }),

  // The session cookie is set by api.leaseting.com but has to be sent from the
  // frontend's origin (Vercel), so it must survive a cross-origin request:
  // SameSite=None, which browsers only accept alongside Secure. Development
  // stays on the defaults — Secure cookies are dropped on http://localhost.
  advanced: {
    database: { generateId: false },
    ...(isProduction && {
      useSecureCookies: true,
      defaultCookieAttributes: { sameSite: 'none', secure: true, httpOnly: true },
    }),
  },

  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    requireEmailVerification: false,
    resetPasswordTokenExpiresIn: RESET_PASSWORD_EXPIRES_IN_SECONDS,
    sendResetPassword: async ({ user, token }) => {
      await deliverPasswordReset(user, token);
    },
  },

  disabledPaths: SERVICE_ONLY_ORGANIZATION_PATHS,

  ...(google ? { socialProviders: google } : {}),

  account: {
    accountLinking: {
      trustedProviders: ['google'],
    },
  },

  onAPIError: {
    errorURL: env.STAFF_APP_URL,
  },

  hooks: {
    before: prepareAuthRequest,
  },

  databaseHooks: {
    user: {
      create: {
        before: (user) => googleGuards.guardGoogleUserCreate(user),
      },
      // A name changed through /auth/update-user is stored the way every other name is.
      update: {
        before: (user) =>
          Promise.resolve(typeof user.name === 'string' ? { data: { ...user, name: normalizePersonName(user.name) } } : undefined),
      },
    },
    account: {
      create: {
        before: (account) => googleGuards.guardGoogleAccountCreate(account),
      },
    },
    session: {
      create: {
        before: async (session) => {
          const preferredOrganizationId = isAcceptInvitationSession()
            ? undefined
            : await googleGuards.finishGoogleSignIn(session);
          const memberships = await prisma.member.findMany({
            where: { userId: session.userId, status: MemberStatus.ACTIVE },
            select: { organizationId: true, role: true },
          });
          return pinSessionData(session, memberships, preferredOrganizationId);
        },
      },
    },
  },

  plugins: [
    expo(),
    // Native clients (the Android parking terminal) cannot hold a browser
    // cookie jar: sign-in answers with a `set-auth-token` header and every
    // later request carries it as `Authorization: Bearer`. Browsers keep
    // using the session cookie exactly as before.
    bearer(),
    admin(),
    organization({
      ac: organizationAc,
      roles: ORGANIZATION_ROLES,
      dynamicAccessControl: { enabled: true },
      allowUserToCreateOrganization: false,
      invitationExpiresIn: INVITATION_LIFETIME_SECONDS,
      membershipLimit: MEMBERSHIP_LIMIT,
      sendInvitationEmail,
    }),
  ],

  trustedOrigins,
});
