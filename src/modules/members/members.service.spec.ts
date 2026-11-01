import { Controller, ExecutionContext, ForbiddenException, Get } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuditAction, MemberStatus } from '@prisma/client';

import { AccessContextService } from '../../core/auth/access-context.service';
import type { OrganizationAuthService } from '../../core/auth/organization-auth.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { PermissionGuard } from '../../core/auth/permission.guard';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { collectRoutes } from '../../core/auth/route-inventory';
import type { AuditEventsService } from '../audit-events/audit-events.service';
import { MEMBER_POLICY_MESSAGES } from './member-policy';
import { MembersService } from './members.service';

jest.mock('../../core/auth/organization-auth.service', () => ({ OrganizationAuthService: class {} }));

/** A staff route, to replay the permission guard after a deactivation. */
@Controller('probe')
class TeamProbeController {
  @Get()
  @RequirePermission('members:view')
  getTeam(): string {
    return 'team';
  }
}

const ORG_A = 'org-a';
const ORG_B = 'org-b';

interface FakeMember {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  status: MemberStatus;
  deactivatedAt: Date | null;
  propertyIds: string[];
  lastActiveAt: Date | null;
  createdAt: Date;
}

const people = {
  owner: { id: 'user-owner', name: 'Olive Owner', email: 'olive@example.com' },
  admin: { id: 'user-admin', name: 'Adam Admin', email: 'adam@example.com' },
  staff: { id: 'user-staff', name: 'Mia Member', email: 'mia@example.com' },
};

const LEASING_AGENT_ID = '6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40';
const RETIRED_ROLE_ID = '9d2e4c1a-7b3f-4e5d-8a6c-1f0b2d3e4a57';

interface FakeRole {
  id: string;
  organizationId: string;
  role: string;
  name: string;
  description: string | null;
  isActive: boolean;
  permission: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Members and sessions in memory, queried the way the services and guards query them. */
function createFakeDatabase() {
  const fakeMember = (fields: Pick<FakeMember, 'id' | 'organizationId' | 'userId' | 'role'>): FakeMember => ({
    status: 'ACTIVE',
    deactivatedAt: null,
    propertyIds: [],
    lastActiveAt: null,
    createdAt: new Date(0),
    ...fields,
  });
  const members: FakeMember[] = [
    fakeMember({ id: 'm-owner', organizationId: ORG_A, userId: people.owner.id, role: 'owner' }),
    fakeMember({ id: 'm-admin', organizationId: ORG_A, userId: people.admin.id, role: 'admin' }),
    fakeMember({ id: 'm-staff', organizationId: ORG_A, userId: people.staff.id, role: 'member' }),
    // The same member also works for another organization.
    fakeMember({ id: 'm-staff-b', organizationId: ORG_B, userId: people.staff.id, role: 'admin' }),
  ];
  const properties = [
    { id: 'property-a', organizationId: ORG_A, name: 'Brickstone', isArchived: false },
    { id: 'property-b', organizationId: ORG_A, name: 'Sunrise Tower', isArchived: false },
    { id: 'property-old', organizationId: ORG_A, name: 'Old Wing', isArchived: true },
  ];
  let sessions = [
    { userId: people.staff.id, token: 'staff-laptop' },
    { userId: people.staff.id, token: 'staff-phone' },
    { userId: people.owner.id, token: 'owner-laptop' },
  ];
  const customRole = (fields: Partial<FakeRole> & Pick<FakeRole, 'role' | 'name'>): FakeRole => ({
    id: `row-${fields.role}`,
    organizationId: ORG_A,
    description: null,
    isActive: true,
    permission: JSON.stringify({ residents: ['view'], leases: ['view', 'manage'] }),
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...fields,
  });
  const roles: FakeRole[] = [
    customRole({ role: LEASING_AGENT_ID, name: 'Leasing agent' }),
    customRole({ role: RETIRED_ROLE_ID, name: 'Retired role', isActive: false }),
  ];

  const withUser = (member: FakeMember) => ({
    ...member,
    user: { ...Object.values(people).find((person) => person.id === member.userId)!, image: null, banned: false, residentAccount: null },
  });
  const matches = (member: FakeMember, where: Record<string, unknown>) =>
    Object.entries(where).every(([field, value]) => member[field as keyof FakeMember] === value);

  const member = {
    findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) => {
      const found = members.find((candidate) => matches(candidate, where));
      return Promise.resolve(found ? withUser(found) : null);
    }),
    update: jest.fn(({ where, data }: { where: { id: string }; data: Partial<FakeMember> }) => {
      const found = members.find((candidate) => candidate.id === where.id)!;
      Object.assign(found, data);
      return Promise.resolve(found);
    }),
  };

  const tx = {
    // lockActiveOwners: `SELECT ... FROM "members" WHERE organization_id = ${organizationId} ... FOR UPDATE`
    // lockCustomRole: `SELECT ... FROM "organization_roles" WHERE ... = ${organizationId} AND ... = ${roleId} FOR UPDATE`
    $queryRaw: jest.fn((sql: TemplateStringsArray, organizationId: string, roleId?: string) => {
      const locked: { id: string }[] = sql.join('?').includes('"organization_roles"')
        ? roles.filter((r) => r.organizationId === organizationId && r.role === roleId)
        : members.filter((m) => m.organizationId === organizationId && m.role === 'owner' && m.status === 'ACTIVE');
      return Promise.resolve(locked.map(({ id }) => ({ id })));
    }),
    member,
    property: {
      findMany: jest.fn(
        ({ where }: { where: { organizationId: string; id: { in: string[] }; isArchived?: boolean } }) =>
          Promise.resolve(
            properties.filter(
              (property) =>
                property.organizationId === where.organizationId &&
                where.id.in.includes(property.id) &&
                (where.isArchived === undefined || property.isArchived === where.isArchived),
            ),
          ),
      ),
    },
    organizationRole: {
      findUniqueOrThrow: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(roles.find((r) => r.id === where.id)!),
      ),
      findMany: jest.fn(({ where }: { where: { organizationId: string; role: { in: string[] } } }) =>
        Promise.resolve(roles.filter((r) => r.organizationId === where.organizationId && where.role.in.includes(r.role))),
      ),
    },
    session: {
      deleteMany: jest.fn(({ where }: { where: { userId: string } }) => {
        const before = sessions.length;
        sessions = sessions.filter((session) => session.userId !== where.userId);
        return Promise.resolve({ count: before - sessions.length });
      }),
    },
  };

  return { members, roles, tx, sessionsOf: (userId: string) => sessions.filter((s) => s.userId === userId) };
}

/** Better Auth's sessions, read for last activity outside the change's transaction. */
const sessionActivity = { session: { groupBy: jest.fn().mockResolvedValue([]) } };

function setup(organizationId = ORG_A) {
  const db = createFakeDatabase();
  const organizationAuth = {
    runInTransaction: jest.fn((_organizationId: string, fn: (tx: unknown) => Promise<unknown>) => fn(db.tx)),
    updateMemberRole: jest.fn((_headers: unknown, input: { memberId: string; role: string }) => {
      const target = db.members.find((m) => m.id === input.memberId)!;
      target.role = input.role;
      return Promise.resolve(target);
    }),
  };
  const auditEvents = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new MembersService(
    sessionActivity as never,
    { organizationId } as never,
    propertyScopeServiceFor(),
    organizationAuth as unknown as OrganizationAuthService,
    auditEvents as unknown as AuditEventsService,
  );
  return { db, organizationAuth, auditEvents, service };
}

const headers = { cookie: 'better-auth.session_token=abc' };

describe('MembersService', () => {
  describe('changeMemberRole', () => {
    it("changes the role through Better Auth and records it in the change's transaction", async () => {
      const { db, organizationAuth, auditEvents, service } = setup();

      await expect(service.changeMemberRole(people.admin, 'm-staff', { role: 'admin' }, headers)).resolves.toMatchObject({
        id: 'm-staff',
        role: 'admin',
        roleName: 'Admin',
        status: 'ACTIVE',
      });

      expect(organizationAuth.updateMemberRole).toHaveBeenCalledWith(headers, {
        organizationId: ORG_A,
        memberId: 'm-staff',
        role: 'admin',
      });
      expect(auditEvents.record).toHaveBeenCalledWith(db.tx, {
        organizationId: ORG_A,
        action: AuditAction.MEMBER_ROLE_CHANGED,
        actor: people.admin,
        target: { type: 'MEMBER', id: 'm-staff', label: 'Mia Member <mia@example.com>' },
        before: { role: 'member', roleName: 'Member' },
        after: { role: 'admin', roleName: 'Admin' },
      });
    });

    describe('to a custom role', () => {
      it('gives it by id through Better Auth, with the role locked, and records its name', async () => {
        const { db, organizationAuth, auditEvents, service } = setup();

        await expect(
          service.changeMemberRole(people.admin, 'm-staff', { role: LEASING_AGENT_ID }, headers),
        ).resolves.toMatchObject({ id: 'm-staff', role: LEASING_AGENT_ID, roleName: 'Leasing agent', audience: 'staff' });

        expect(db.tx.$queryRaw.mock.calls.some(([sql]) => sql.join('?').includes('"organization_roles"'))).toBe(true);
        expect(organizationAuth.updateMemberRole).toHaveBeenCalledWith(headers, {
          organizationId: ORG_A,
          memberId: 'm-staff',
          role: LEASING_AGENT_ID,
        });
        expect(auditEvents.record).toHaveBeenCalledWith(
          db.tx,
          expect.objectContaining({
            action: AuditAction.MEMBER_ROLE_CHANGED,
            before: { role: 'member', roleName: 'Member' },
            after: { role: LEASING_AGENT_ID, roleName: 'Leasing agent' },
          }),
        );
      });

      it('moves a custom role holder back to a system role, naming the old role in the event', async () => {
        const { db, auditEvents, service } = setup();
        db.members.find((m) => m.id === 'm-staff')!.role = LEASING_AGENT_ID;

        await service.changeMemberRole(people.admin, 'm-staff', { role: 'member' }, headers);

        expect(auditEvents.record).toHaveBeenCalledWith(
          db.tx,
          expect.objectContaining({
            before: { role: LEASING_AGENT_ID, roleName: 'Leasing agent' },
            after: { role: 'member', roleName: 'Member' },
          }),
        );
      });

      it('refuses an inactive role and writes nothing', async () => {
        const { organizationAuth, auditEvents, service } = setup();

        await expect(
          service.changeMemberRole(people.admin, 'm-staff', { role: RETIRED_ROLE_ID }, headers),
        ).rejects.toThrow(MEMBER_POLICY_MESSAGES.inactiveRole);
        expect(organizationAuth.updateMemberRole).not.toHaveBeenCalled();
        expect(auditEvents.record).not.toHaveBeenCalled();
      });

      it("answers 404 for another organization's role", async () => {
        const { db, organizationAuth, service } = setup();
        db.roles[0].organizationId = ORG_B;

        await expect(
          service.changeMemberRole(people.admin, 'm-staff', { role: LEASING_AGENT_ID }, headers),
        ).rejects.toThrow('Role not found');
        expect(organizationAuth.updateMemberRole).not.toHaveBeenCalled();
      });
    });

    it('writes nothing when a safeguard refuses', async () => {
      const { organizationAuth, auditEvents, service } = setup();

      await expect(service.changeMemberRole(people.admin, 'm-owner', { role: 'admin' }, headers)).rejects.toThrow(
        MEMBER_POLICY_MESSAGES.ownerOrAdminTarget,
      );
      await expect(service.changeMemberRole(people.owner, 'm-owner', { role: 'admin' }, headers)).rejects.toThrow(
        MEMBER_POLICY_MESSAGES.ownRole,
      );
      expect(organizationAuth.updateMemberRole).not.toHaveBeenCalled();
      expect(auditEvents.record).not.toHaveBeenCalled();
    });

    it('locks and counts the active owners before deciding', async () => {
      const { db, service } = setup();

      await service.changeMemberRole(people.owner, 'm-admin', { role: 'member' }, headers);

      expect(db.tx.$queryRaw).toHaveBeenCalledWith(expect.anything(), ORG_A);
      expect(db.tx.$queryRaw.mock.calls[0][0].join('?')).toContain('FOR UPDATE');
    });

    it('only finds members of the active organization', async () => {
      const { service } = setup();

      await expect(service.changeMemberRole(people.owner, 'm-staff-b', { role: 'member' }, headers)).rejects.toThrow(
        'Member not found',
      );
    });
  });

  describe('deactivateMember', () => {
    it('turns the member off here, keeps the row, revokes every session, and records it', async () => {
      const { db, auditEvents, service } = setup();

      const result = await service.deactivateMember(people.admin, 'm-staff');

      expect(result).toMatchObject({ id: 'm-staff', status: 'DEACTIVATED' });
      expect(result.deactivatedAt).toBeInstanceOf(Date);
      expect(db.members.find((m) => m.id === 'm-staff')).toMatchObject({ status: 'DEACTIVATED' });
      expect(db.members.find((m) => m.id === 'm-staff-b')).toMatchObject({ status: 'ACTIVE' });
      expect(db.sessionsOf(people.staff.id)).toEqual([]);
      expect(db.sessionsOf(people.owner.id)).toHaveLength(1);
      expect(auditEvents.record).toHaveBeenCalledWith(
        db.tx,
        expect.objectContaining({
          action: AuditAction.MEMBER_DEACTIVATED,
          before: { status: 'ACTIVE' },
          after: { status: 'DEACTIVATED', revokedSessions: 2 },
        }),
      );
    });

    it('rejects the next request in that organization and keeps access in the other', async () => {
      const { db, service } = setup();
      await service.deactivateMember(people.admin, 'm-staff');

      // Their old sessions are gone, so the auth guard answers 401 to them.
      expect(db.sessionsOf(people.staff.id)).toEqual([]);

      // Signed in again, the permission guard refuses org A and lets org B through.
      const [teamRoute] = collectRoutes([TeamProbeController]);
      const guard = new PermissionGuard(new Reflector(), new AccessContextService({ member: db.tx.member } as never));
      const requestIn = (activeOrganizationId: string) =>
        ({
          getHandler: () => teamRoute.handler,
          getClass: () => TeamProbeController,
          switchToHttp: () => ({
            getRequest: () => ({ session: { user: { id: people.staff.id }, session: { activeOrganizationId } } }),
          }),
        }) as unknown as ExecutionContext;

      await expect(guard.canActivate(requestIn(ORG_A))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(guard.canActivate(requestIn(ORG_B))).resolves.toBe(true);
    });

    it('refuses yourself and an admin acting on another admin', async () => {
      const { db, auditEvents, service } = setup();
      db.members.push({ ...db.members[1], id: 'm-admin-2', userId: 'user-admin-2' });

      await expect(service.deactivateMember(people.admin, 'm-admin')).rejects.toThrow(
        MEMBER_POLICY_MESSAGES.ownDeactivation,
      );
      await expect(service.deactivateMember(people.admin, 'm-owner')).rejects.toThrow(
        MEMBER_POLICY_MESSAGES.ownerOrAdminTarget,
      );
      expect(db.tx.session.deleteMany).not.toHaveBeenCalled();
      expect(auditEvents.record).not.toHaveBeenCalled();
    });
  });

  describe('reactivateMember', () => {
    it('turns the member back on and records it', async () => {
      const { db, auditEvents, service } = setup();
      await service.deactivateMember(people.owner, 'm-admin');
      auditEvents.record.mockClear();

      await expect(service.reactivateMember(people.owner, 'm-admin')).resolves.toMatchObject({
        status: 'ACTIVE',
        deactivatedAt: null,
      });
      expect(db.members.find((m) => m.id === 'm-admin')).toMatchObject({ status: 'ACTIVE', deactivatedAt: null });
      expect(auditEvents.record).toHaveBeenCalledWith(
        db.tx,
        expect.objectContaining({ action: AuditAction.MEMBER_REACTIVATED, after: { status: 'ACTIVE' } }),
      );
    });
  });

  describe('setMemberPropertyAccess', () => {
    it('limits a member to some properties and records the change with the names', async () => {
      const { db, auditEvents, service } = setup();

      const result = await service.setMemberPropertyAccess(people.owner, 'm-staff', { propertyIds: ['property-a'] });

      expect(db.members.find((m) => m.id === 'm-staff')?.propertyIds).toEqual(['property-a']);
      expect(result.propertyAccess).toEqual({
        isLimited: true,
        propertyIds: ['property-a'],
        properties: [{ id: 'property-a', organizationId: ORG_A, name: 'Brickstone', isArchived: false }],
      });
      expect(auditEvents.record).toHaveBeenCalledTimes(1);
      expect(auditEvents.record).toHaveBeenCalledWith(
        db.tx,
        expect.objectContaining({
          action: AuditAction.MEMBER_PROPERTY_ACCESS_CHANGED,
          target: { type: 'MEMBER', id: 'm-staff', label: 'Mia Member <mia@example.com>' },
          before: { propertyIds: [], propertyNames: [] },
          after: { propertyIds: ['property-a'], propertyNames: ['Brickstone'] },
        }),
      );
    });

    it('gives every property back with an empty list', async () => {
      const { db, auditEvents, service } = setup();
      db.members.find((m) => m.id === 'm-staff')!.propertyIds = ['property-a'];

      const result = await service.setMemberPropertyAccess(people.admin, 'm-staff', { propertyIds: [] });

      expect(result.propertyAccess).toEqual({ isLimited: false, propertyIds: [], properties: [] });
      expect(auditEvents.record).toHaveBeenCalledWith(
        db.tx,
        expect.objectContaining({ before: { propertyIds: ['property-a'], propertyNames: ['Brickstone'] } }),
      );
    });

    it('writes nothing when the limits do not change', async () => {
      const { db, auditEvents, service } = setup();
      db.members.find((m) => m.id === 'm-staff')!.propertyIds = ['property-b', 'property-a'];

      await service.setMemberPropertyAccess(people.owner, 'm-staff', { propertyIds: ['property-a', 'property-b'] });

      expect(db.tx.member.update).not.toHaveBeenCalled();
      expect(auditEvents.record).not.toHaveBeenCalled();
    });

    it('refuses an archived or unknown property', async () => {
      const { auditEvents, service } = setup();

      await expect(
        service.setMemberPropertyAccess(people.owner, 'm-staff', { propertyIds: ['property-old', 'nowhere'] }),
      ).rejects.toMatchObject({ response: { code: 'UNKNOWN_PROPERTY', details: { propertyIds: ['nowhere', 'property-old'] } } });
      expect(auditEvents.record).not.toHaveBeenCalled();
    });

    it('keeps a limited admin within their own properties', async () => {
      const { db, service } = setup();
      db.members.find((m) => m.id === 'm-admin')!.propertyIds = ['property-a'];

      await expect(
        service.setMemberPropertyAccess(people.admin, 'm-staff', { propertyIds: ['property-b'] }),
      ).rejects.toMatchObject({ response: { code: 'PROPERTY_NOT_HELD' } });
      await expect(
        service.setMemberPropertyAccess(people.admin, 'm-staff', { propertyIds: ['property-a'] }),
      ).rejects.toMatchObject({ response: { code: 'PROPERTY_NOT_HELD' } });
    });

    it('never limits the owner', async () => {
      const { service } = setup();

      await expect(
        service.setMemberPropertyAccess(people.admin, 'm-owner', { propertyIds: ['property-a'] }),
      ).rejects.toMatchObject({ response: { code: 'OWNER_NOT_LIMITED' } });
    });
  });

  describe('last active', () => {
    it('reports the latest of recorded activity and session activity in this organization', async () => {
      const { db, service } = setup();
      db.members.find((m) => m.id === 'm-staff')!.lastActiveAt = new Date('2026-10-30T08:00:00Z');
      sessionActivity.session.groupBy.mockResolvedValueOnce([
        { userId: people.staff.id, _max: { updatedAt: new Date('2026-10-31T01:00:00Z') } },
      ]);

      const result = await service.setMemberPropertyAccess(people.owner, 'm-staff', { propertyIds: ['property-a'] });

      expect(result.lastActiveAt).toEqual(new Date('2026-10-31T01:00:00Z'));
      expect(sessionActivity.session.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: { in: [people.staff.id] }, activeOrganizationId: ORG_A } }),
      );
    });

    it('is null for someone who never signed in', async () => {
      const { service } = setup();

      await expect(service.setMemberPropertyAccess(people.owner, 'm-staff', { propertyIds: [] })).resolves.toMatchObject({
        lastActiveAt: null,
      });
    });
  });

  describe('transferOwnership', () => {
    it('promotes the target to owner, keeps the old owner as admin, and records one event', async () => {
      const { db, organizationAuth, auditEvents, service } = setup();

      await expect(service.transferOwnership(people.owner, 'm-staff', headers)).resolves.toMatchObject({
        previousOwner: { id: 'm-owner', role: 'admin' },
        newOwner: { id: 'm-staff', role: 'owner' },
      });

      expect(organizationAuth.updateMemberRole).toHaveBeenCalledWith(headers, {
        organizationId: ORG_A,
        memberId: 'm-staff',
        role: 'owner',
      });
      expect(db.members.find((m) => m.id === 'm-owner')?.role).toBe('admin');
      expect(auditEvents.record).toHaveBeenCalledTimes(1);
      expect(auditEvents.record).toHaveBeenCalledWith(
        db.tx,
        expect.objectContaining({
          action: AuditAction.OWNERSHIP_TRANSFERRED,
          before: { ownerMemberId: 'm-owner', newOwnerRole: 'member', newOwnerPropertyIds: [] },
          after: { ownerMemberId: 'm-staff', previousOwnerRole: 'admin', newOwnerPropertyIds: [] },
        }),
      );
    });

    it('clears the new owner property limits: owners have every property', async () => {
      const { db, auditEvents, service } = setup();
      db.members.find((m) => m.id === 'm-staff')!.propertyIds = ['property-a'];

      const { newOwner } = await service.transferOwnership(people.owner, 'm-staff', headers);

      expect(db.members.find((m) => m.id === 'm-staff')?.propertyIds).toEqual([]);
      expect(newOwner.propertyAccess.isLimited).toBe(false);
      expect(auditEvents.record).toHaveBeenCalledWith(
        db.tx,
        expect.objectContaining({ before: expect.objectContaining({ newOwnerPropertyIds: ['property-a'] }) as object }),
      );
    });

    it('is refused to an admin', async () => {
      const { organizationAuth, service } = setup();

      await expect(service.transferOwnership(people.admin, 'm-staff', headers)).rejects.toThrow(
        MEMBER_POLICY_MESSAGES.transferNotOwner,
      );
      expect(organizationAuth.updateMemberRole).not.toHaveBeenCalled();
    });
  });
});
