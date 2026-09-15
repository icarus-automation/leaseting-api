import 'dotenv/config';

import { prisma } from '../../src/core/database/prisma.client';
import { seedBaseAccounts } from './accounts';
import { seedMaintenanceRequestDemo } from './maintenance-requests';
import { BOARDING_HOUSE, ORG_SLUG, seedProdData } from './prod-data';

/**
 * The one command a fresh production database needs:
 *
 *   docker compose exec api bun run seed:prod
 *
 * Creates the super admin, the organization and the parking terminal
 * attendant, then its opening portfolio — Brickstone with bills, late fees,
 * a GCash destination, and Residence Care logins. The house fixture skips
 * when it already exists; late-fee settings still land on a re-run.
 *
 * A shipped feature gets a few pitch samples on top of that core, attached to
 * the existing tenants and never adding one. Maintenance requests: one Open on
 * 106 and one In progress on 101, added on a fresh database and on a re-run
 * alike, never duplicated.
 */
async function main(): Promise<void> {
  await seedBaseAccounts();
  await seedProdData();
  await seedMaintenanceRequestDemo(ORG_SLUG, BOARDING_HOUSE);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
