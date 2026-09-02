import { expo } from '@better-auth/expo';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { admin, bearer, organization } from 'better-auth/plugins';

import { env } from '../config/env.config';
import { prisma } from '../database/prisma.client';
import {
  adminRole,
  memberRole,
  organizationAc,
  ownerRole,
  parkingAttendantRole,
  tenantRole,
} from './organization-access';
import {
  PARKING_ATTENDANT_ROLE,
  PARKING_SESSION_LIFETIME_SECONDS,
  TENANT_ROLE,
  isDedicatedAppRole,
} from './organization-roles';

const isProduction = env.NODE_ENV === 'production';

const trustedOrigins = [
  ...env.CORS_ALLOWED_ORIGINS,
  `${env.MOBILE_APP_SCHEME}://`,
  ...(env.NODE_ENV === 'development'
    ? ['exp://', 'exp://**', 'http://localhost:*', 'http://127.0.0.1:*']
    : []),
];

// admin plugin        -> system-level role on user.role ('admin' = platform super admin, gates
//                         the @Roles(['admin']) internal onboarding endpoints).
// organization plugin  -> membership/roles on `members` (see organization-roles.ts).
// sign-up disabled     -> accounts are created only via prisma/seeds/index.ts, internal
//                         onboarding, or Residence Care activation — never through the public API.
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

  databaseHooks: {
    session: {
      create: {
        before: async (session) => {
          const memberships = await prisma.member.findMany({
            where: { userId: session.userId },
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
      roles: {
        owner: ownerRole,
        admin: adminRole,
        member: memberRole,
        [TENANT_ROLE]: tenantRole,
        [PARKING_ATTENDANT_ROLE]: parkingAttendantRole,
      },
      allowUserToCreateOrganization: false,
    }),
  ],

  trustedOrigins,
});
