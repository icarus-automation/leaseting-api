import 'dotenv/config';

import { Client } from 'pg';

/**
 * Makes the role in DATABASE_URL a non-superuser owner of the database.
 *
 * RLS is why this exists. Postgres always lets a superuser through a policy,
 * and lets a table's owner through unless the table is FORCE ROW LEVEL
 * SECURITY (ours are, see prisma/rls/tenant-policies.sql). So the app must
 * connect as a role that is neither superuser nor BYPASSRLS, or every policy
 * in the schema is decorative.
 *
 * Owner rather than a grants-only role (that's scripts/setup-app-role.ts, the
 * local-dev shape): owning the database and the public schema means the same
 * connection can run `prisma migrate deploy`, so a deploy needs exactly one
 * connection string and no second privileged step.
 *
 * Runs as the postgres superuser (ADMIN_DATABASE_URL) from the container
 * entrypoint before migrations, on every boot. Idempotent by design — it
 * re-syncs the password and ownership rather than assuming first-boot state,
 * which is what makes it survive a restored volume or a rotated secret.
 */
const ADMIN_URL = process.env.ADMIN_DATABASE_URL;
const APP_URL = process.env.DATABASE_URL;

interface AppConnection {
  role: string;
  password: string;
  database: string;
}

/** Doubling the quote is the whole escape — standard_conforming_strings is on by default. */
function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function parseAppConnection(url: string): AppConnection {
  const parsed = new URL(url);
  const role = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));

  if (!role || !password || !database) {
    throw new Error('DATABASE_URL must include a user, a password and a database name.');
  }
  return { role, password, database };
}

async function main(): Promise<void> {
  if (!ADMIN_URL) {
    console.log('ADMIN_DATABASE_URL is not set — skipping owner-role setup.');
    return;
  }
  if (!APP_URL) {
    throw new Error('DATABASE_URL is required.');
  }

  const app = parseAppConnection(APP_URL);
  const adminRole = decodeURIComponent(new URL(ADMIN_URL).username);

  // Demoting the connection that is doing the demoting would lock the next
  // deploy out of its own database.
  if (adminRole === app.role) {
    console.warn(
      `ADMIN_DATABASE_URL and DATABASE_URL both connect as "${app.role}" — skipping owner-role ` +
        'setup. RLS is not enforced against a superuser; point DATABASE_URL at a separate role.',
    );
    return;
  }

  const client = new Client({ connectionString: ADMIN_URL });
  await client.connect();

  try {
    const role = quoteIdentifier(app.role);
    const database = quoteIdentifier(app.database);
    const password = quoteLiteral(app.password);

    const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [app.role]);

    if (rowCount) {
      await client.query(
        `ALTER ROLE ${role} WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${password}`,
      );
      console.log(`Role "${app.role}" already existed — password and privileges re-synced.`);
    } else {
      await client.query(
        `CREATE ROLE ${role} WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${password}`,
      );
      console.log(`Role "${app.role}" created.`);
    }

    await client.query(`ALTER DATABASE ${database} OWNER TO ${role}`);
    await client.query(`ALTER SCHEMA public OWNER TO ${role}`);
    await client.query(`GRANT ALL ON SCHEMA public TO ${role}`);

    console.log(`Role "${app.role}" now owns database "${app.database}" and its public schema.`);

    const { rows } = await client.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1',
      [app.role],
    );
    if (rows[0]?.rolsuper || rows[0]?.rolbypassrls) {
      throw new Error(
        `Role "${app.role}" still has SUPERUSER or BYPASSRLS — row level security would not be ` +
          'enforced for app queries.',
      );
    }
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
