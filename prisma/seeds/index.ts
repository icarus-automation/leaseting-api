import 'dotenv/config';

import { prisma } from '../../src/core/database/prisma.client';
import { seedBaseAccounts } from './accounts';

/**
 * Base seed: super admin + the organization and its owner, nothing else.
 * Run locally with `bun run db:seed` or `bun x prisma db seed`.
 * Production container: `docker compose exec api bun run seed:base`.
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
