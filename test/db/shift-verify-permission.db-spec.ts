import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { permissionsOfCustomRole } from '../../src/core/auth/custom-roles';
import { withMovedCodes } from '../../src/core/auth/permission-splits.fixture';
import { ALL_PERMISSIONS } from '../../src/core/auth/permissions';
import { PrismaService } from '../../src/core/database/prisma.service';

const MIGRATION = readFileSync(
  join(__dirname, '..', '..', 'prisma', 'migrations', '20261204100037_parking_shift_verify_permission', 'migration.sql'),
  'utf8',
);

/** Stored statements as the API wrote them while confirming lived under parking, plus ones the app cannot read. */
const STORED: Record<string, string> = {
  supervisor: JSON.stringify({ parking: ['view', 'void', 'confirm_shift'] }),
  confirmOnly: JSON.stringify({ parking: ['confirm_shift'] }),
  alreadyVerifies: JSON.stringify({ parking: ['confirm_shift'], parking_shifts: ['verify'] }),
  viewer: JSON.stringify({ parking: ['view'], bills: ['view'] }),
  notJson: '{not json',
  notAnObject: JSON.stringify(['parking:confirm_shift']),
  notAnArray: JSON.stringify({ parking: 'confirm_shift' }),
};

/** The codes each statement granted before verification had its own permission. */
const BEFORE: Record<string, string[]> = {
  supervisor: ['parking:view', 'parking:void', 'parking:confirm_shift'],
  confirmOnly: ['parking:confirm_shift'],
  alreadyVerifies: ['parking:confirm_shift'],
  viewer: ['parking:view', 'bills:view'],
};

const inCatalogOrder = (codes: string[]) => ALL_PERMISSIONS.filter((code) => codes.includes(code));

/** The custom role backfill, run against real rows the way `migrate deploy` runs it. */
describe('migration parking_shift_verify_permission (Postgres)', () => {
  const prisma = new PrismaService();
  const roleIds = new Map<string, string>();

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: 'Shift verify permission', slug: `shift-verify-${randomUUID()}` },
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

  it('lets every custom role that could confirm a shift verify one, then changes nothing on a second run', async () => {
    await prisma.$executeRawUnsafe(MIGRATION);
    const afterFirst = await Promise.all(Object.keys(STORED).map(storedPermission));

    for (const [key, codes] of Object.entries(BEFORE)) {
      const permission = await storedPermission(key);
      expect({ key, granted: permissionsOfCustomRole({ permission }) }).toEqual({
        key,
        granted: inCatalogOrder(withMovedCodes(codes)),
      });
    }

    await prisma.$executeRawUnsafe(MIGRATION);
    await expect(Promise.all(Object.keys(STORED).map(storedPermission))).resolves.toEqual(afterFirst);
  });

  it('keeps the old action, so an API rolled back to the previous image still reads it', async () => {
    const statement = JSON.parse(await storedPermission('supervisor')) as Record<string, string[]>;

    expect(statement.parking).toEqual(['view', 'void', 'confirm_shift']);
    expect(statement.parking_shifts).toEqual(['verify']);
  });

  it('leaves a role that never confirmed, and statements the app cannot read, byte for byte', async () => {
    for (const key of ['alreadyVerifies', 'viewer', 'notJson', 'notAnObject', 'notAnArray']) {
      await expect(storedPermission(key)).resolves.toBe(STORED[key]);
    }
  });
});
