import 'dotenv/config';

import { prisma } from '../../src/core/database/prisma.client';
import { seedBaseAccounts } from './accounts';
import { seedLakeviewDemo } from './lakeview';
import { seedMaintenanceRequestDemo } from './maintenance-requests';
import { BOARDING_HOUSE, ORG_SLUG, seedOpeningDay, seedProdData } from './prod-data';

async function main(): Promise<void> {
  // The starter notice dates from the day the house opened, before any tenant moved in.
  await seedBaseAccounts({ privacyNoticeSince: seedOpeningDay() });
  await seedProdData();
  await seedMaintenanceRequestDemo(ORG_SLUG, BOARDING_HOUSE);
  await seedLakeviewDemo(ORG_SLUG, BOARDING_HOUSE);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
