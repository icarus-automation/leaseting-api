import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const PRISMA_DIR = join(__dirname, '..', '..', '..', 'prisma');
const MIGRATIONS_DIR = join(PRISMA_DIR, 'migrations');

/** Production runs migrations only, so a policy that lives in tenant-policies.sql alone never reaches it. */
const REQUIRED_STATEMENTS = (table: string): string[] => [
  `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`,
  // Without FORCE, the table owner, which is what production connects as, skips the policy.
  `ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`,
  `CREATE POLICY "tenant_isolation" ON "${table}"`,
];

function tenantTables(): string[] {
  const policies = readFileSync(join(PRISMA_DIR, 'rls', 'tenant-policies.sql'), 'utf8');
  return [...policies.matchAll(/ALTER TABLE "([a-z_]+)" ENABLE ROW LEVEL SECURITY;/g)].map((match) => match[1]);
}

function allMigrationSql(): string {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => readFileSync(join(MIGRATIONS_DIR, entry.name, 'migration.sql'), 'utf8'))
    .join('\n');
}

describe('tenant row-level security', () => {
  it('reads the tenant tables from tenant-policies.sql', () => {
    expect(tenantTables().length).toBeGreaterThan(40);
    expect(tenantTables()).toContain('parking_terminals');
  });

  it('enables, forces, and writes the policy for every tenant table in a migration', () => {
    const migrations = allMigrationSql();
    const missing = tenantTables().flatMap((table) =>
      REQUIRED_STATEMENTS(table)
        .filter((statement) => !migrations.includes(statement))
        .map((statement) => `${table}: ${statement}`),
    );

    expect(missing).toEqual([]);
  });
});
