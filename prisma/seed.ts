import 'dotenv/config';

import { prisma } from '../src/core/database/prisma.client';
import { seedBaseAccounts } from './seed-accounts';

/**
 * Base seed: super admin + the organization and its owner, nothing else.
 * `bun prisma/seed.ts`, or automatically after `prisma migrate dev`.
 *
 * Portfolio fixtures live elsewhere — `prisma/seed-demo-data.ts` for the full
 * local demo, `prisma/seed-prod.ts` for production's opening data.
 */
seedBaseAccounts()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
