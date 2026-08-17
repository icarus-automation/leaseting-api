import 'dotenv/config';

import { prisma } from '../src/core/database/prisma.client';
import { seedBaseAccounts } from './seed-accounts';
import { seedProdData } from './seed-prod-data';

/**
 * The one command a fresh production database needs:
 *
 *   docker compose exec api node dist/prisma/seed-prod.js
 *
 * Creates the super admin and the organization, then its opening portfolio —
 * Brickstone with two months of trading. Both halves skip what already exists,
 * so re-running it after a redeploy is a no-op.
 */
async function main(): Promise<void> {
  await seedBaseAccounts();
  await seedProdData();
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
