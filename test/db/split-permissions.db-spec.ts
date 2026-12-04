import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { permissionsOfCustomRole } from '../../src/core/auth/custom-roles';
import { withSplitCodes } from '../../src/core/auth/permission-splits.fixture';
import { ALL_PERMISSIONS } from '../../src/core/auth/permissions';
import { PrismaService } from '../../src/core/database/prisma.service';

const MIGRATION = readFileSync(
  join(__dirname, '..', '..', 'prisma', 'migrations', '20261204065152_split_coarse_permissions', 'migration.sql'),
  'utf8',
);

/** Stored statements as the API wrote them before the split, plus ones the app cannot read. */
const STORED: Record<string, string> = {
  everySplitCode: JSON.stringify({
    bills: ['view'],
    reports: ['view'],
    settings: ['manage'],
    parking_setup: ['manage'],
    parking: ['view'],
  }),
  reportsOnly: JSON.stringify({ reports: ['view'] }),
  alreadyHasOnePart: JSON.stringify({ settings: ['manage'], billing_setup: ['manage'] }),
  untouched: JSON.stringify({ bills: ['view'], leases: ['view', 'manage'] }),
  notJson: '{not json',
  notAnObject: JSON.stringify(['reports:view']),
  notAnArray: JSON.stringify({ reports: 'view' }),
};

/** The codes each statement granted before the split. */
const BEFORE: Record<string, string[]> = {
  everySplitCode: ['bills:view', 'reports:view', 'settings:manage', 'parking_setup:manage', 'parking:view'],
  reportsOnly: ['reports:view'],
  alreadyHasOnePart: ['settings:manage', 'billing_setup:manage'],
  untouched: ['bills:view', 'leases:view', 'leases:manage'],
};

const inCatalogOrder = (codes: string[]) => ALL_PERMISSIONS.filter((code) => codes.includes(code));

/** The custom role backfill, run against real rows the way `migrate deploy` runs it. */
describe('migration split_coarse_permissions (Postgres)', () => {
  const prisma = new PrismaService();
  const roleIds = new Map<string, string>();

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: 'Permission split', slug: `permission-split-${randomUUID()}` },
    });
    for (const [key, permission] of Object.entries(STORED)) {
      const role = randomUUID();
      roleIds.set(key, role);
      await prisma.organizationRole.create({
        data: { organizationId: organization.id, role, permission, name: key, nameKey: key.toLowerCase() },
      });
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const storedPermission = async (key: string) =>
    (await prisma.organizationRole.findFirstOrThrow({ where: { role: roleIds.get(key) } })).permission;

  it('keeps every custom role at exactly the access it had, then changes nothing on a second run', async () => {
    await prisma.$executeRawUnsafe(MIGRATION);
    const afterFirst = await Promise.all(Object.keys(STORED).map(storedPermission));

    for (const [key, codes] of Object.entries(BEFORE)) {
      const permission = await storedPermission(key);
      expect({ key, granted: permissionsOfCustomRole({ permission }) }).toEqual({
        key,
        granted: inCatalogOrder(withSplitCodes(codes)),
      });
    }

    await prisma.$executeRawUnsafe(MIGRATION);
    await expect(Promise.all(Object.keys(STORED).map(storedPermission))).resolves.toEqual(afterFirst);
  });

  it('keeps the old action, so an API rolled back to the previous image still reads it', async () => {
    const statement = JSON.parse(await storedPermission('everySplitCode')) as Record<string, string[]>;

    expect(statement.reports).toContain('view');
    expect(statement.settings).toEqual(['manage']);
    expect(statement.parking_setup).toEqual(['manage']);
  });

  it('leaves a role without a split code, and statements the app cannot read, byte for byte', async () => {
    for (const key of ['untouched', 'notJson', 'notAnObject', 'notAnArray']) {
      await expect(storedPermission(key)).resolves.toBe(STORED[key]);
    }
  });
});
