import 'dotenv/config';

import { prisma } from '../../src/core/database/prisma.client';
import { seedBaseAccounts } from './accounts';
import { seedMaintenanceRequestDemo } from './maintenance-requests';
import { BOARDING_HOUSE, ORG_SLUG, seedCondoProperty, seedProdData } from './prod-data';

async function main(): Promise<void> {
  await seedBaseAccounts();
  await seedProdData();
  await seedCondoProperty(); // Includes owner dues, utilities, payments, resale history, and portal access.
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
