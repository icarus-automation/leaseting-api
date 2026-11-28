import 'dotenv/config';

import { readFile } from 'node:fs/promises';

import { prisma } from '../../src/core/database/prisma.client';
import { R2StorageService } from '../../src/core/storage/r2-storage.service';
import { seedBaseAccounts } from './accounts';
import { seedLakeviewDemo } from './lakeview';
import { seedMaintenanceRequestDemo } from './maintenance-requests';
import { normalizeStoredNames } from './person-names';
import {
  BOARDING_HOUSE,
  ORG_SLUG,
  SEED_VALID_ID_KEY,
  SEED_VALID_ID_PATH,
  seedOpeningDay,
  seedProdData,
} from './prod-data';

/** The seeded Valid ID row points at this object. Without it, opening the file is a 404. */
async function uploadSeedValidId(): Promise<void> {
  await new R2StorageService().putObjectIfMissing(
    SEED_VALID_ID_KEY,
    await readFile(SEED_VALID_ID_PATH),
    'application/pdf',
  );
}

async function main(): Promise<void> {
  // The starter notice dates from the day the house opened, before any tenant moved in.
  await seedBaseAccounts({ privacyNoticeSince: seedOpeningDay() });
  await seedProdData();
  await uploadSeedValidId();
  await seedMaintenanceRequestDemo(ORG_SLUG, BOARDING_HOUSE);
  await seedLakeviewDemo(ORG_SLUG, BOARDING_HOUSE);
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
