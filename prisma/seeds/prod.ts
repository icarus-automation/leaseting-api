import 'dotenv/config';

import { prisma } from '../../src/core/database/prisma.client';
import { seedBaseAccounts, seedBrickstoneStaff } from './accounts';
import { seedMaintenanceRequestDemo } from './maintenance-requests';
import { normalizeStoredNames } from './person-names';
import {
  BOARDING_HOUSE,
  ORG_SLUG,
  seedCondo,
  seedOpeningDay,
  seedProdData,
} from './prod-data';

async function main(): Promise<void> {
  // The starter notice dates from the day the house opened, before any tenant moved in.
  await seedBaseAccounts({ privacyNoticeSince: seedOpeningDay() });
  const { organizationId, propertyId } = await seedProdData();
  await seedCondo(organizationId);
  await seedMaintenanceRequestDemo(ORG_SLUG, BOARDING_HOUSE);
  await seedBrickstoneStaff(organizationId, propertyId);
  // Last, so names already in the database, typed before the API normalized them, are fixed in place.
  await normalizeStoredNames();
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
