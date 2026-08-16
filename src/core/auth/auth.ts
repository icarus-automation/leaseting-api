import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { admin, organization } from 'better-auth/plugins';

import { env } from '../config/env.config';
import { prisma } from '../database/prisma.client';

// admin plugin        -> system-level role on user.role ('admin' = platform super admin, gates
//                         the @Roles(['admin']) internal onboarding endpoints).
// organization plugin  -> membership/roles on `members` (owner/admin/member).
// sign-up disabled     -> accounts are created only via prisma/seed.ts or the internal onboarding
//                         endpoints (src/modules/internal), never through the public API.
export const auth = betterAuth({
  baseURL: env.APP_URL,
  basePath: '/api/v1/auth',

  database: prismaAdapter(prisma, { provider: 'postgresql' }),

  advanced: { database: { generateId: false } },

  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    requireEmailVerification: false,
  },

  plugins: [
    admin(),
    organization({}),
  ],

  trustedOrigins: env.CORS_ALLOWED_ORIGINS,
});
