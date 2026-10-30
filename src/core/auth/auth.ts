import { expo } from '@better-auth/expo';
import { MemberStatus } from '@prisma/client';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { admin, bearer, organization } from 'better-auth/plugins';

import { env } from '../config/env.config';
import { prisma } from '../database/prisma.client';
import { sendInvitationEmail } from './invitation-email.hook';
import {
  DEACTIVATED_MEMBER_MESSAGE,
  INVITATION_LIFETIME_SECONDS,
  PARKING_ATTENDANT_ROLE,
  PARKING_SESSION_LIFETIME_SECONDS,
  isDedicatedAppRole,
} from './organization-roles';
import { ORGANIZATION_ROLES, organizationAc } from './permissions';

const isProduction = env.NODE_ENV === 'production';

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
const SERVICE_ONLY_ORGANIZATION_PATHS = [
  '/organization/invite-member',
  '/organization/cancel-invitation',
  '/organization/accept-invitation',
  '/organization/reject-invitation',
  '/organization/update-member-role',
  '/organization/remove-member',
  '/organization/leave',
];

// Tenants and parking attendants are members too, so Better Auth's default
// cap of 100 members would block staff invites in an ordinary portfolio.
const MEMBERSHIP_LIMIT = Number.MAX_SAFE_INTEGER;

// A deactivated member keeps their row but must not be able to switch back
// into that organization. The permission guard would refuse every call there
// anyway; this turns the switch itself away with a reason.
const rejectSwitchIntoDeactivatedMembership = createAuthMiddleware(async (ctx) => {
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
  },

  disabledPaths: SERVICE_ONLY_ORGANIZATION_PATHS,

  hooks: {
    before: rejectSwitchIntoDeactivatedMembership,
  },

  databaseHooks: {
    session: {
      create: {
        before: async (session) => {
          // Deactivated memberships are skipped, so someone turned off in one
          // organization signs straight into the one they still belong to.
          const memberships = await prisma.member.findMany({
            where: { userId: session.userId, status: MemberStatus.ACTIVE },
            select: { organizationId: true, role: true },
          });
          // Residence Care and the parking terminal never call
          // organization/set-active, so their one membership pins the session.
          const dedicatedAppMembership = memberships.find((membership) =>
            isDedicatedAppRole(membership.role),
          );
          const activeOrganizationId =
            dedicatedAppMembership?.organizationId ??
            (memberships.length === 1 ? memberships[0].organizationId : session.activeOrganizationId);

          // Only the terminal overrides the expiry; see the constant for why.
          // The bearer token carries the session, so the cookie's own maxAge
          // (still the global default) does not apply to it.
          const isParkingSession = dedicatedAppMembership?.role === PARKING_ATTENDANT_ROLE;
          return {
            data: {
              ...session,
              activeOrganizationId,
              ...(isParkingSession && {
                expiresAt: new Date(Date.now() + PARKING_SESSION_LIFETIME_SECONDS * 1000),
              }),
            },
          };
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
      allowUserToCreateOrganization: false,
      invitationExpiresIn: INVITATION_LIFETIME_SECONDS,
      membershipLimit: MEMBERSHIP_LIMIT,
      sendInvitationEmail,
    }),
  ],

  trustedOrigins,
});
