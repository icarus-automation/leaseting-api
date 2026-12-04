import { HttpException } from '@nestjs/common';
import { AuditAction, MemberStatus, Prisma } from '@prisma/client';

import { ALL_PERMISSIONS, Permission, customRoleOf, permissionsGrantedBy, permissionsOf } from '../../core/auth/permissions';
import type { AuditEventsService } from '../audit-events/audit-events.service';
import { ROLE_ERROR_CODES } from './role-policy';
import { RolesService } from './roles.service';

const ORG_A = 'org-a';
const ORG_B = 'org-b';

const LEASING_AGENT_ID = '6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40';
const NIGHT_GUARD_ID = '9d2e4c1a-7b3f-4e5d-8a6c-1f0b2d3e4a57';
const COLLECTIONS_ID = '2b8f6e3d-1c4a-4f7e-9d5b-0a3c6e8f1b24';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const people = {
  owner: { id: 'user-owner', name: 'Olive Owner', email: 'olive@example.com' },
  admin: { id: 'user-admin', name: 'Adam Admin', email: 'adam@example.com' },
  staff: { id: 'user-staff', name: 'Mia Member', email: 'mia@example.com' },
  clerk: { id: 'user-clerk', name: 'Cole Clerk', email: 'cole@example.com' },
};

interface FakeRole {
  id: string;
  organizationId: string;
  role: string;
  name: string;
  nameKey: string;
  description: string | null;
  isActive: boolean;
  permission: string;
  createdAt: Date;
  updatedAt: Date;
}

interface FakeMember {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  status: MemberStatus;
}

const statementOf = (permissions: Permission[]) => {
  const statement: Record<string, string[]> = {};
  for (const permission of permissions) {
    const [area, action] = permission.split(':');
    (statement[area] ??= []).push(action);
  }
  return JSON.stringify(statement);
};

const codesOf = (role: Pick<FakeRole, 'permission'>) => permissionsGrantedBy([customRoleOf(role.permission)]);

const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });

/**
 * Roles and members in memory, queried the way RolesService and the helpers it
 * shares query them. The same object serves as the client and the
 * transaction, and every write lands in `writes`.
 */
function createFakeDatabase() {
  const role = (fields: Partial<FakeRole> & Pick<FakeRole, 'role' | 'name'>, permissions: Permission[]): FakeRole => ({
    id: `row-${fields.role}`,
    organizationId: ORG_A,
    nameKey: fields.name.toLowerCase(),
    description: null,
    isActive: true,
    permission: statementOf(permissions),
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    ...fields,
  });

  const roles: FakeRole[] = [
    role({ role: LEASING_AGENT_ID, name: 'Leasing agent', description: 'Front desk' }, [
      'residents:view',
      'leases:view',
      'leases:manage',
    ]),
    role({ role: NIGHT_GUARD_ID, name: 'Night guard', isActive: false }, ['parking:view']),
    role({ role: COLLECTIONS_ID, name: 'Collections clerk' }, ['reports:view_collections', 'bills:view']),
    // The same name in another organization does not collide.
    role({ id: 'row-b', role: '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'Courier', organizationId: ORG_B }, [
      'bills:view',
    ]),
  ];

  const members: FakeMember[] = [
    { id: 'm-owner', organizationId: ORG_A, userId: people.owner.id, role: 'owner', status: MemberStatus.ACTIVE },
    { id: 'm-admin', organizationId: ORG_A, userId: people.admin.id, role: 'admin', status: MemberStatus.ACTIVE },
    { id: 'm-staff', organizationId: ORG_A, userId: people.staff.id, role: 'member', status: MemberStatus.ACTIVE },
    { id: 'm-clerk', organizationId: ORG_A, userId: people.clerk.id, role: COLLECTIONS_ID, status: MemberStatus.ACTIVE },
    { id: 'm-agent-1', organizationId: ORG_A, userId: 'user-agent-1', role: LEASING_AGENT_ID, status: MemberStatus.ACTIVE },
    // Deactivated, but still holding the role.
    { id: 'm-agent-2', organizationId: ORG_A, userId: 'user-agent-2', role: LEASING_AGENT_ID, status: MemberStatus.DEACTIVATED },
    { id: 'm-resident', organizationId: ORG_A, userId: 'user-resident', role: 'resident', status: MemberStatus.ACTIVE },
  ];

  const writes: string[] = [];
  const findByKey = (key: { organizationId: string; role: string }) =>
    roles.find((r) => r.organizationId === key.organizationId && r.role === key.role);
  const assertNameFree = (candidate: FakeRole) => {
    if (roles.some((r) => r.id !== candidate.id && r.organizationId === candidate.organizationId && r.nameKey === candidate.nameKey)) {
      throw uniqueViolation();
    }
  };

  type RoleWhere = {
    organizationId: string;
    isActive?: boolean;
    nameKey?: string;
    role?: { in?: string[]; not?: string };
  };
  const matchesRole = (r: FakeRole, where: RoleWhere) =>
    r.organizationId === where.organizationId &&
    (where.isActive === undefined || r.isActive === where.isActive) &&
    (where.nameKey === undefined || r.nameKey === where.nameKey) &&
    (where.role?.in === undefined || where.role.in.includes(r.role)) &&
    (where.role?.not === undefined || r.role !== where.role.not);

  // Like Prisma, every read and write hands back a copy, never the stored row.
  const copy = (r: FakeRole | undefined) => (r ? { ...r } : null);

  const organizationRole = {
    findMany: jest.fn(({ where, orderBy }: { where: RoleWhere; orderBy?: unknown }) => {
      const found = roles.filter((r) => matchesRole(r, where)).map((r) => ({ ...r }));
      return Promise.resolve(orderBy ? found.sort((a, b) => a.nameKey.localeCompare(b.nameKey)) : found);
    }),
    findFirst: jest.fn(({ where }: { where: RoleWhere }) => Promise.resolve(copy(roles.find((r) => matchesRole(r, where))))),
    findUnique: jest.fn(({ where }: { where: { organizationId_role: { organizationId: string; role: string } } }) =>
      Promise.resolve(copy(findByKey(where.organizationId_role))),
    ),
    findUniqueOrThrow: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve(copy(roles.find((r) => r.id === where.id))!)),
    create: jest.fn(({ data }: { data: Omit<FakeRole, 'id' | 'isActive' | 'createdAt' | 'updatedAt'> }) => {
      const created: FakeRole = {
        ...data,
        id: `row-${data.role}`,
        isActive: true,
        createdAt: new Date('2026-10-30T00:00:00Z'),
        updatedAt: new Date('2026-10-30T00:00:00Z'),
      };
      assertNameFree(created);
      roles.push(created);
      writes.push(`create ${created.name}`);
      return Promise.resolve({ ...created });
    }),
    update: jest.fn(
      ({ where, data }: { where: { organizationId_role: { organizationId: string; role: string } }; data: Partial<FakeRole> }) => {
        const found = findByKey(where.organizationId_role)!;
        assertNameFree({ ...found, ...data });
        Object.assign(found, data, { updatedAt: new Date('2026-10-30T01:00:00Z') });
        writes.push(`update ${found.role}`);
        return Promise.resolve({ ...found });
      },
    ),
    delete: jest.fn(({ where }: { where: { organizationId_role: { organizationId: string; role: string } } }) => {
      const found = findByKey(where.organizationId_role)!;
      roles.splice(roles.indexOf(found), 1);
      writes.push(`delete ${found.role}`);
      return Promise.resolve({ ...found });
    }),
  };

  const member = {
    findFirst: jest.fn(({ where }: { where: Partial<FakeMember> }) => {
      const found = members.find((m) =>
        Object.entries(where).every(([field, value]) => m[field as keyof FakeMember] === value),
      );
      const person = Object.values(people).find((p) => p.id === found?.userId);
      return Promise.resolve(
        found ? { ...found, deactivatedAt: null, createdAt: new Date(0), user: { ...person, image: null, banned: false, residentAccount: null } } : null,
      );
    }),
    groupBy: jest.fn(({ where }: { where: { organizationId: string; role?: { contains: string } } }) => {
      const counts = new Map<string, number>();
      for (const m of members) {
        if (m.organizationId !== where.organizationId) continue;
        if (where.role && !m.role.includes(where.role.contains)) continue;
        counts.set(m.role, (counts.get(m.role) ?? 0) + 1);
      }
      return Promise.resolve([...counts].map(([roleName, count]) => ({ role: roleName, _count: { _all: count } })));
    }),
  };

  const db = {
    organizationRole,
    member,
    $executeRaw: jest.fn().mockResolvedValue(1),
    // lockCustomRole: `SELECT "id" FROM "organization_roles" WHERE ... = ${organizationId} AND ... = ${roleId} FOR UPDATE`
    $queryRaw: jest.fn((_sql: TemplateStringsArray, organizationId: string, roleId: string) =>
      Promise.resolve(roles.filter((r) => r.organizationId === organizationId && r.role === roleId).map(({ id }) => ({ id }))),
    ),
    $transaction: jest.fn<Promise<unknown>, [(tx: unknown) => Promise<unknown>]>(),
  };
  // runInTenantTransaction: the transaction is the same in-memory database.
  db.$transaction.mockImplementation((fn) => fn(db));

  return { db, roles, members, writes };
}

function setup(organizationId = ORG_A) {
  const fake = createFakeDatabase();
  const auditEvents = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new RolesService(
    fake.db as never,
    { organizationId } as never,
    auditEvents as unknown as AuditEventsService,
  );
  return { ...fake, auditEvents, service };
}

/** The status and body a refusal answers with. */
async function refusalOf(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return { status: error.getStatus(), ...(error.getResponse() as object) };
    throw error;
  }
  throw new Error('Expected a refusal');
}

describe('RolesService', () => {
  describe('getAllRoles', () => {
    it('lists the locked system roles first, then custom roles by name, with who holds them', async () => {
      const { service } = setup();

      const roles = await service.getAllRoles({});

      expect(roles.map((r) => [r.id, r.kind, r.isLocked, r.isActive, r.isAssignable, r.memberCount])).toEqual([
        ['owner', 'system', true, true, false, 1],
        ['admin', 'system', true, true, true, 1],
        ['member', 'system', true, true, true, 1],
        ['resident', 'system', true, true, false, 1],
        ['parking_attendant', 'system', true, true, false, 0],
        [COLLECTIONS_ID, 'custom', false, true, true, 1],
        [LEASING_AGENT_ID, 'custom', false, true, true, 2],
        [NIGHT_GUARD_ID, 'custom', false, false, false, 0],
      ]);
      expect(roles.find((r) => r.id === 'resident')).toMatchObject({
        name: 'Resident',
        audience: 'resident',
        permissions: [],
      });
      expect(roles.find((r) => r.id === LEASING_AGENT_ID)).toMatchObject({
        name: 'Leasing agent',
        description: 'Front desk',
        audience: 'staff',
        permissions: ['residents:view', 'leases:view', 'leases:manage'],
      });
    });

    it('filters by kind and by active state', async () => {
      const { service } = setup();
      const ids = async (query: object) => (await service.getAllRoles(query)).map((r) => r.id);

      await expect(ids({ kind: 'system' })).resolves.toEqual(['owner', 'admin', 'member', 'resident', 'parking_attendant']);
      await expect(ids({ kind: 'custom' })).resolves.toEqual([COLLECTIONS_ID, LEASING_AGENT_ID, NIGHT_GUARD_ID]);
      await expect(ids({ kind: 'custom', isActive: true })).resolves.toEqual([COLLECTIONS_ID, LEASING_AGENT_ID]);
      // System roles are always active, so they never match `isActive: false`.
      await expect(ids({ isActive: false })).resolves.toEqual([NIGHT_GUARD_ID]);
      await expect(ids({ isActive: true })).resolves.toHaveLength(7);
    });
  });

  describe('getRole', () => {
    it('reads a system role by name and a custom role by id', async () => {
      const { service } = setup();

      await expect(service.getRole('parking_attendant')).resolves.toMatchObject({
        id: 'parking_attendant',
        kind: 'system',
        isLocked: true,
        isAssignable: false,
        audience: 'parking',
      });
      await expect(service.getRole(LEASING_AGENT_ID)).resolves.toMatchObject({ name: 'Leasing agent', memberCount: 2 });
    });

    it("answers 404 for an unknown id and for another organization's role", async () => {
      const { service } = setup();

      await expect(refusalOf(service.getRole('5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b'))).resolves.toMatchObject({
        status: 404,
        code: ROLE_ERROR_CODES.notFound,
      });
      await expect(refusalOf(service.getRole('7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'))).resolves.toMatchObject({
        status: 404,
      });
    });
  });

  describe('createRole', () => {
    const body = { name: 'Accountant', description: 'Books and payments', permissions: ['payments:view', 'bills:view', 'payments:void'] };

    it('stores an active role under a fresh UUID with a Better Auth statement, and records it in the same transaction', async () => {
      const { db, roles, auditEvents, service } = setup();

      const created = await service.createRole(people.admin, body);

      expect(created).toMatchObject({
        name: 'Accountant',
        description: 'Books and payments',
        kind: 'custom',
        isLocked: false,
        isActive: true,
        isAssignable: true,
        audience: 'staff',
        permissions: ['bills:view', 'payments:view', 'payments:void'],
        memberCount: 0,
      });
      expect(created.id).toMatch(UUID);

      const stored = roles.find((r) => r.role === created.id)!;
      expect(stored).toMatchObject({ organizationId: ORG_A, nameKey: 'accountant' });
      expect(JSON.parse(stored.permission)).toEqual({ bills: ['view'], payments: ['view', 'void'] });

      expect(db.$transaction).toHaveBeenCalledTimes(1);
      expect(auditEvents.record).toHaveBeenCalledWith(db, {
        organizationId: ORG_A,
        action: AuditAction.ROLE_CREATED,
        actor: people.admin,
        target: { type: 'ROLE', id: created.id, label: 'Accountant' },
        after: {
          name: 'Accountant',
          description: 'Books and payments',
          isActive: true,
          permissions: ['bills:view', 'payments:view', 'payments:void'],
        },
      });
    });

    it('refuses unknown codes, naming them, and writes nothing', async () => {
      const { writes, auditEvents, service } = setup();

      await expect(
        refusalOf(service.createRole(people.owner, { ...body, permissions: ['bills:view', 'bills:approve', 'ac:create'] })),
      ).resolves.toMatchObject({
        status: 400,
        code: ROLE_ERROR_CODES.unknownPermission,
        details: { permissions: ['bills:approve', 'ac:create'] },
      });
      expect(writes).toEqual([]);
      expect(auditEvents.record).not.toHaveBeenCalled();
    });

    it('refuses codes marked non-grantable, even from the owner', async () => {
      const { writes, service } = setup();

      await expect(
        refusalOf(service.createRole(people.owner, { ...body, permissions: ['members:view', 'members:update', 'roles:manage'] })),
      ).resolves.toMatchObject({
        status: 400,
        code: ROLE_ERROR_CODES.notGrantable,
        details: { permissions: ['members:update', 'roles:manage'] },
      });
      expect(writes).toEqual([]);
    });

    describe('no granting beyond what you hold', () => {
      it('refuses codes a member lacks, naming them, and writes nothing', async () => {
        const { writes, auditEvents, service } = setup();

        await expect(refusalOf(service.createRole(people.staff, body))).resolves.toMatchObject({
          status: 403,
          code: ROLE_ERROR_CODES.notHeld,
          details: { permissions: ['payments:void'] },
        });
        expect(writes).toEqual([]);
        expect(auditEvents.record).not.toHaveBeenCalled();
      });

      it("weighs a custom role holder by that role's codes", async () => {
        const { writes, service } = setup();

        await expect(
          refusalOf(service.createRole(people.clerk, { ...body, permissions: ['reports:view_collections', 'bills:manage'] })),
        ).resolves.toMatchObject({ status: 403, details: { permissions: ['bills:manage'] } });
        await expect(
          service.createRole(people.clerk, { ...body, permissions: ['reports:view_collections', 'bills:view'] }),
        ).resolves.toMatchObject({ permissions: ['bills:view', 'reports:view_collections'] });
        expect(writes).toEqual(['create Accountant']);
      });

      it('lets owners and admins give every grantable code', async () => {
        const { service } = setup();
        const grantable = ALL_PERMISSIONS.filter(
          (code) => !['members:invite', 'members:update', 'members:deactivate', 'roles:manage'].includes(code),
        );

        await expect(service.createRole(people.owner, { ...body, permissions: grantable })).resolves.toMatchObject({
          permissions: grantable,
        });
      });
    });

    it('keeps names unique per organization, whatever the case', async () => {
      const { writes, service } = setup();

      for (const name of ['leasing AGENT', 'Admin', 'parking attendant']) {
        await expect(refusalOf(service.createRole(people.admin, { ...body, name }))).resolves.toMatchObject({
          status: 409,
          code: ROLE_ERROR_CODES.nameTaken,
        });
      }
      expect(writes).toEqual([]);
      await expect(service.createRole(people.admin, { ...body, name: 'Courier' })).resolves.toMatchObject({ name: 'Courier' });
    });

    it('answers 409 when a concurrent create took the name first', async () => {
      const { db, service } = setup();
      db.organizationRole.findFirst.mockResolvedValueOnce(null);

      await expect(refusalOf(service.createRole(people.admin, { ...body, name: 'Night guard' }))).resolves.toMatchObject({
        status: 409,
        code: ROLE_ERROR_CODES.nameTaken,
      });
    });
  });

  describe('updateRole', () => {
    it('writes and records only what changed', async () => {
      const { roles, auditEvents, service, db } = setup();

      const updated = await service.updateRole(people.admin, LEASING_AGENT_ID, {
        name: 'Leasing officer',
        description: 'Front desk',
        permissions: ['residents:view', 'leases:view'],
      });

      expect(updated).toMatchObject({ id: LEASING_AGENT_ID, name: 'Leasing officer', permissions: ['residents:view', 'leases:view'], memberCount: 2 });
      expect(roles.find((r) => r.role === LEASING_AGENT_ID)).toMatchObject({ nameKey: 'leasing officer' });
      expect(auditEvents.record).toHaveBeenCalledWith(db, {
        organizationId: ORG_A,
        action: AuditAction.ROLE_UPDATED,
        actor: people.admin,
        target: { type: 'ROLE', id: LEASING_AGENT_ID, label: 'Leasing officer' },
        before: { name: 'Leasing agent', permissions: ['residents:view', 'leases:view', 'leases:manage'] },
        after: { name: 'Leasing officer', permissions: ['residents:view', 'leases:view'] },
      });
    });

    it('keeps the id members hold, so a rename moves nobody', async () => {
      const { members, service } = setup();

      await service.updateRole(people.admin, LEASING_AGENT_ID, { name: 'Leasing officer' });

      expect(members.filter((m) => m.role === LEASING_AGENT_ID)).toHaveLength(2);
    });

    it('clears a description with null, and changes only the case of a name', async () => {
      const { service } = setup();

      await expect(
        service.updateRole(people.admin, LEASING_AGENT_ID, { name: 'Leasing Agent', description: null }),
      ).resolves.toMatchObject({ name: 'Leasing Agent', description: null });
    });

    it('writes nothing for a request that changes nothing', async () => {
      const { writes, auditEvents, service } = setup();

      await expect(
        service.updateRole(people.admin, LEASING_AGENT_ID, {
          name: 'Leasing agent',
          permissions: ['leases:manage', 'residents:view', 'leases:view'],
        }),
      ).resolves.toMatchObject({ name: 'Leasing agent' });
      expect(writes).toEqual([]);
      expect(auditEvents.record).not.toHaveBeenCalled();
    });

    it('refuses an empty request', async () => {
      const { service } = setup();

      await expect(refusalOf(service.updateRole(people.admin, LEASING_AGENT_ID, {}))).resolves.toMatchObject({
        status: 400,
        code: ROLE_ERROR_CODES.nothingToUpdate,
      });
    });

    it.each(['owner', 'admin', 'member', 'resident', 'parking_attendant'])('keeps the %s system role locked', async (roleId) => {
      const { writes, auditEvents, service } = setup();

      await expect(refusalOf(service.updateRole(people.owner, roleId, { name: 'Boss' }))).resolves.toMatchObject({
        status: 403,
        code: ROLE_ERROR_CODES.locked,
      });
      expect(writes).toEqual([]);
      expect(auditEvents.record).not.toHaveBeenCalled();
    });

    it('refuses unknown and non-grantable codes', async () => {
      const { service } = setup();

      await expect(
        refusalOf(service.updateRole(people.admin, LEASING_AGENT_ID, { permissions: ['residents:view', 'residents:delete'] })),
      ).resolves.toMatchObject({ code: ROLE_ERROR_CODES.unknownPermission, details: { permissions: ['residents:delete'] } });
      await expect(
        refusalOf(service.updateRole(people.admin, LEASING_AGENT_ID, { permissions: ['members:invite'] })),
      ).resolves.toMatchObject({ code: ROLE_ERROR_CODES.notGrantable });
    });

    describe('no granting beyond what you hold', () => {
      it('refuses adding a code the actor lacks', async () => {
        const { writes, service } = setup();

        await expect(
          refusalOf(service.updateRole(people.clerk, COLLECTIONS_ID, { permissions: ['reports:view_collections', 'bills:view', 'payments:void'] })),
        ).resolves.toMatchObject({ status: 403, code: ROLE_ERROR_CODES.notHeld, details: { permissions: ['payments:void'] } });
        expect(writes).toEqual([]);
      });

      it('refuses editing a role that already holds codes the actor lacks, even to trim it', async () => {
        const { writes, service } = setup();
        const leasingCodes = { permissions: ['residents:view', 'leases:view', 'leases:manage'] };

        await expect(
          refusalOf(service.updateRole(people.clerk, LEASING_AGENT_ID, { permissions: ['residents:view'] })),
        ).resolves.toMatchObject({ status: 403, code: ROLE_ERROR_CODES.notHeld, details: leasingCodes });
        await expect(
          refusalOf(service.updateRole(people.clerk, LEASING_AGENT_ID, { name: 'Renamed' })),
        ).resolves.toMatchObject({ status: 403, details: leasingCodes });
        expect(writes).toEqual([]);
      });
    });

    it("refuses another role's name, whatever the case", async () => {
      const { service } = setup();

      await expect(
        refusalOf(service.updateRole(people.admin, LEASING_AGENT_ID, { name: 'NIGHT GUARD' })),
      ).resolves.toMatchObject({ status: 409, code: ROLE_ERROR_CODES.nameTaken });
    });

    it('locks the role row before reading it', async () => {
      const { db, service } = setup();

      await service.updateRole(people.admin, LEASING_AGENT_ID, { name: 'Leasing officer' });

      const [sql, organizationId, roleId] = db.$queryRaw.mock.calls[0];
      expect(sql.join('?')).toContain('FOR UPDATE');
      expect([organizationId, roleId]).toEqual([ORG_A, LEASING_AGENT_ID]);
    });

    it("answers 404 for another organization's role", async () => {
      const { service } = setup();

      await expect(
        refusalOf(service.updateRole(people.admin, '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', { name: 'Mine now' })),
      ).resolves.toMatchObject({ status: 404 });
    });
  });

  describe('duplicateRole', () => {
    it("copies a custom role's codes and description into a new active role, and records the source", async () => {
      const { db, auditEvents, service } = setup();

      const copy = await service.duplicateRole(people.admin, NIGHT_GUARD_ID, {});

      expect(copy).toMatchObject({ name: 'Night guard (copy)', isActive: true, permissions: ['parking:view'], memberCount: 0 });
      expect(copy.id).not.toBe(NIGHT_GUARD_ID);
      expect(auditEvents.record).toHaveBeenCalledWith(db, {
        organizationId: ORG_A,
        action: AuditAction.ROLE_DUPLICATED,
        actor: people.admin,
        target: { type: 'ROLE', id: copy.id, label: 'Night guard (copy)' },
        after: {
          name: 'Night guard (copy)',
          description: null,
          isActive: true,
          permissions: ['parking:view'],
          sourceRoleId: NIGHT_GUARD_ID,
          sourceRoleName: 'Night guard',
        },
      });

      await expect(service.duplicateRole(people.admin, NIGHT_GUARD_ID, {})).resolves.toMatchObject({
        name: 'Night guard (copy 2)',
      });
      await expect(service.duplicateRole(people.admin, LEASING_AGENT_ID, {})).resolves.toMatchObject({
        description: 'Front desk',
      });
    });

    it('copies a system staff role without the codes custom roles cannot hold', async () => {
      const { service } = setup();

      const copy = await service.duplicateRole(people.owner, 'admin', { name: 'Office manager' });

      expect(copy).toMatchObject({ name: 'Office manager', description: null, kind: 'custom' });
      expect(copy.permissions).not.toEqual(expect.arrayContaining(['members:invite']));
      expect(copy.permissions).toEqual(
        permissionsOf('admin').filter(
          (code) => !['members:invite', 'members:update', 'members:deactivate', 'roles:manage'].includes(code),
        ),
      );
      await expect(service.duplicateRole(people.owner, 'member', {})).resolves.toMatchObject({
        name: 'Member (copy)',
        permissions: permissionsOf('member'),
      });
    });

    it.each(['resident', 'parking_attendant'])('refuses to copy the %s role', async (roleId) => {
      const { writes, service } = setup();

      await expect(refusalOf(service.duplicateRole(people.owner, roleId, {}))).resolves.toMatchObject({
        status: 400,
        code: ROLE_ERROR_CODES.notCopyable,
      });
      expect(writes).toEqual([]);
    });

    it('refuses a taken name, and a copy with codes the actor lacks', async () => {
      const { writes, service } = setup();

      await expect(
        refusalOf(service.duplicateRole(people.admin, NIGHT_GUARD_ID, { name: 'leasing agent' })),
      ).resolves.toMatchObject({ status: 409, code: ROLE_ERROR_CODES.nameTaken });
      await expect(refusalOf(service.duplicateRole(people.clerk, LEASING_AGENT_ID, {}))).resolves.toMatchObject({
        status: 403,
        code: ROLE_ERROR_CODES.notHeld,
      });
      expect(writes).toEqual([]);
    });
  });

  describe('setRoleActive', () => {
    it('turns a role off and back on, recording each change', async () => {
      const { db, auditEvents, service } = setup();

      await expect(service.setRoleActive(people.admin, LEASING_AGENT_ID, { isActive: false })).resolves.toMatchObject({
        isActive: false,
        isAssignable: false,
        // Holders keep it: turning a role off stops new assignments only.
        memberCount: 2,
      });
      expect(auditEvents.record).toHaveBeenLastCalledWith(
        db,
        expect.objectContaining({ action: AuditAction.ROLE_DEACTIVATED, before: { isActive: true }, after: { isActive: false } }),
      );

      await expect(service.setRoleActive(people.admin, LEASING_AGENT_ID, { isActive: true })).resolves.toMatchObject({
        isActive: true,
      });
      expect(auditEvents.record).toHaveBeenLastCalledWith(
        db,
        expect.objectContaining({ action: AuditAction.ROLE_ACTIVATED, before: { isActive: false }, after: { isActive: true } }),
      );
    });

    it('answers 409 when the role is already in that state', async () => {
      const { writes, service } = setup();

      await expect(refusalOf(service.setRoleActive(people.admin, NIGHT_GUARD_ID, { isActive: false }))).resolves.toMatchObject({
        status: 409,
        code: ROLE_ERROR_CODES.alreadyInactive,
      });
      await expect(refusalOf(service.setRoleActive(people.admin, LEASING_AGENT_ID, { isActive: true }))).resolves.toMatchObject({
        code: ROLE_ERROR_CODES.alreadyActive,
      });
      expect(writes).toEqual([]);
    });

    it.each(['member', 'resident'])('keeps the %s system role locked', async (roleId) => {
      const { service } = setup();

      await expect(refusalOf(service.setRoleActive(people.owner, roleId, { isActive: false }))).resolves.toMatchObject({
        status: 403,
        code: ROLE_ERROR_CODES.locked,
      });
    });
  });

  describe('deleteRole', () => {
    it('is blocked while anyone holds the role, deactivated people included, and says how many', async () => {
      const { roles, writes, auditEvents, service } = setup();

      await expect(refusalOf(service.deleteRole(people.owner, LEASING_AGENT_ID))).resolves.toEqual({
        status: 409,
        error: 'Conflict',
        code: ROLE_ERROR_CODES.inUse,
        message: '2 people have this role. Give them another role before deleting it.',
        details: { memberCount: 2 },
      });
      expect(roles.some((r) => r.role === LEASING_AGENT_ID)).toBe(true);
      expect(writes).toEqual([]);
      expect(auditEvents.record).not.toHaveBeenCalled();
    });

    it('deletes an unused role and records what it was', async () => {
      const { db, roles, auditEvents, service } = setup();

      await expect(service.deleteRole(people.admin, NIGHT_GUARD_ID)).resolves.toMatchObject({
        id: NIGHT_GUARD_ID,
        name: 'Night guard',
        memberCount: 0,
      });
      expect(roles.some((r) => r.role === NIGHT_GUARD_ID)).toBe(false);
      expect(auditEvents.record).toHaveBeenCalledWith(db, {
        organizationId: ORG_A,
        action: AuditAction.ROLE_DELETED,
        actor: people.admin,
        target: { type: 'ROLE', id: NIGHT_GUARD_ID, label: 'Night guard' },
        before: { name: 'Night guard', description: null, isActive: false, permissions: ['parking:view'] },
      });
    });

    it.each(['owner', 'admin', 'member', 'resident', 'parking_attendant'])(
      'keeps the %s system role locked',
      async (roleId) => {
        const { writes, service } = setup();

        await expect(refusalOf(service.deleteRole(people.owner, roleId))).resolves.toMatchObject({
          status: 403,
          code: ROLE_ERROR_CODES.locked,
        });
        expect(writes).toEqual([]);
      },
    );

    it('refuses a role with codes the actor lacks, and answers 404 for an unknown one', async () => {
      const { service } = setup();

      await expect(refusalOf(service.deleteRole(people.clerk, NIGHT_GUARD_ID))).resolves.toMatchObject({
        status: 403,
        code: ROLE_ERROR_CODES.notHeld,
        details: { permissions: ['parking:view'] },
      });
      await expect(refusalOf(service.deleteRole(people.owner, '5e4d3c2b-1a0f-4e9d-8c7b-6a5f4e3d2c1b'))).resolves.toMatchObject({
        status: 404,
      });
    });
  });

  it('stores statements the shared role builder reads back exactly', async () => {
    const { roles, service } = setup();
    const permissions: Permission[] = ['units:view', 'bills:manage', 'kit:use'];

    const created = await service.createRole(people.owner, { name: 'Round trip', permissions });

    expect(codesOf(roles.find((r) => r.role === created.id)!)).toEqual(['units:view', 'bills:manage', 'kit:use']);
  });
});
