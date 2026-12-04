import '../setup-env';

/**
 * Database specs run against a real Postgres: a migrated, throwaway database.
 * The audit log is append-only, so rows these specs write are never removed.
 * Connecting as a NOBYPASSRLS role (such as app_user) also exercises RLS.
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error(
    'TEST_DATABASE_URL is not set. Point it at a migrated, throwaway Postgres database, ' +
      'for example postgresql://app_user:password@localhost:5432/leaseting_test.',
  );
}
process.env.DATABASE_URL = testDatabaseUrl;
