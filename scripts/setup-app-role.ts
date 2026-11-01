import 'dotenv/config';

import { prisma } from '../src/core/database/prisma.client';

// Restricted, non-superuser role for exercising RLS locally (which superusers
// and table owners always bypass) — `SET ROLE app_user` in psql, then check a
// resident table with and without app.current_org_id set. Production does not use
// this: there the app connects as the owner role scripts/ensure-owner-role.ts
// creates, which is NOBYPASSRLS against FORCE-RLS tables.
const APP_ROLE = 'app_user';

function escapeLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

async function main() {
  const password = process.env.APP_USER_DB_PASSWORD;
  if (!password) {
    throw new Error('APP_USER_DB_PASSWORD is required (set it in .env).');
  }

  const [{ current_user: currentUser }] = await prisma.$queryRaw<{ current_user: string }[]>`
    SELECT current_user
  `;
  if (currentUser === APP_ROLE) {
    throw new Error(
      `DATABASE_URL is already connected as "${APP_ROLE}". Point it at the owner/superuser ` +
        'connection to run this script (it needs CREATE ROLE / GRANT privileges).',
    );
  }

  const escapedPassword = escapeLiteral(password);
  const [{ exists }] = await prisma.$queryRaw<{ exists: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${APP_ROLE}) AS exists
  `;

  if (exists) {
    await prisma.$executeRawUnsafe(`ALTER ROLE ${APP_ROLE} WITH LOGIN PASSWORD '${escapedPassword}'`);
    console.log(`Role "${APP_ROLE}" already exists — password synced.`);
  } else {
    await prisma.$executeRawUnsafe(`CREATE ROLE ${APP_ROLE} WITH LOGIN PASSWORD '${escapedPassword}'`);
    console.log(`Role "${APP_ROLE}" created.`);
  }

  await prisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
  await prisma.$executeRawUnsafe(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`,
  );
  await prisma.$executeRawUnsafe(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_ROLE}`,
  );

  console.log(`Schema usage + table grants applied for "${APP_ROLE}".`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
