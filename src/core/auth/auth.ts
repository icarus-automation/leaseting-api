import { expo } from '@better-auth/expo';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { admin, organization } from 'better-auth/plugins';

import { env } from '../config/env.config';
import { prisma } from '../database/prisma.client';
import { adminRole, memberRole, organizationAc, ownerRole, tenantRole } from './organization-access';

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
// organization plugin  -> membership/roles on `members` (owner/admin/member/tenant).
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
          const tenantMembership = memberships.find((membership) => membership.role === 'tenant');
          const activeOrganizationId =
            tenantMembership?.organizationId ??
            (memberships.length === 1 ? memberships[0].organizationId : session.activeOrganizationId);
          return { data: { ...session, activeOrganizationId } };
        },
      },
    },
  },

  plugins: [
    expo(),
    admin(),
    organization({
      ac: organizationAc,
      roles: {
        owner: ownerRole,
        admin: adminRole,
        member: memberRole,
        tenant: tenantRole,
      },
      allowUserToCreateOrganization: false,
    }),
  ],

  trustedOrigins,
});
