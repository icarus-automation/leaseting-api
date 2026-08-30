import 'dotenv/config';

import { prisma } from '../../src/core/database/prisma.client';
import { seedBaseAccounts } from './accounts';

/**
 * Base seed: super admin + the organization and its owner, nothing else.
 * `bun prisma/seeds/index.ts`, or automatically after `prisma migrate dev`.
 *
 * Portfolio fixtures live in `prisma/seeds/prod.ts` (`bun run db:seed:prod`).
 */
seedBaseAccounts()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
