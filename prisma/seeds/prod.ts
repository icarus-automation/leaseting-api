import 'dotenv/config';

import { prisma } from '../../src/core/database/prisma.client';
import { seedBaseAccounts } from './accounts';
import { seedProdData } from './prod-data';

/**
 * The one command a fresh production database needs:
 *
 *   docker compose exec api node dist/prisma/seeds/prod.js
 *
 * Creates the super admin, the organization and the parking terminal
 * attendant, then its opening portfolio — Brickstone with bills, a GCash
 * destination, and Residence Care logins. Both halves skip what already
 * exists, so re-running after a redeploy is a no-op.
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
