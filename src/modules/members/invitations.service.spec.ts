import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuditAction } from '@prisma/client';

import type { InvitationEmailData } from '../../core/auth/invitation-email.hook';
import { createInvitationToken } from '../../core/auth/invitation-token';
import type { OrganizationAuthService } from '../../core/auth/organization-auth.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import type { AuditEventsService } from '../audit-events/audit-events.service';
import { INVITATION_ERROR_CODES, INVITATION_MESSAGES, InvitationsService } from './invitations.service';
import { INVITATION_ROLE_MESSAGES } from './invitation-acceptance';
import { STAFF_EMAIL_MESSAGES } from './member-records';
import { MEMBER_POLICY_MESSAGES } from './member-policy';

jest.mock('../../core/auth/organization-auth.service', () => ({ OrganizationAuthService: class {} }));
jest.mock('better-auth/crypto', () => ({
  hashPassword: jest.fn((password: string) => Promise.resolve(`hashed:${password}`)),
  verifyPassword: jest.fn(({ hash, password }: { hash: string; password: string }) =>
    Promise.resolve(hash === `hashed:${password}`),
  ),
}));
jest.mock('../../core/auth/google-config', () => ({ isGoogleSignInEnabled: jest.fn(() => true) }));

const ORG = 'org-1';
const ORGANIZATION_NAME = 'Brickstone Realty';
const LEASING_AGENT_ID = '6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40';
const RETIRED_ROLE_ID = '9d2e4c1a-7b3f-4e5d-8a6c-1f0b2d3e4a57';
const PROPERTY_A = 'b1f3c7a2-5d4e-4f6a-9b8c-0d1e2f3a4b5c';
const DAY_MS = 24 * 60 * 60 * 1000;
const admin = { id: 'user-admin', name: 'Adam Admin', email: 'adam@example.com' };
const headers = { cookie: 'better-auth.session_token=abc' };

interface FakeInvitation {
  id: string;
  organizationId: string;
  email: string;
  role: string;
  status: string;
  expiresAt: Date;
  createdAt: Date;
  propertyIds: string[];
  user: { id: string; name: string };
}

interface FakeUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  members: { organizationId: string; role: string; status: string }[];
}

function setup({ actorRole = 'admin', actorPropertyIds = [] as string[] } = {}) {
  const invitations: FakeInvitation[] = [];
  const customRole = (role: string, name: string, isActive: boolean) => ({
    id: `row-${role}`,
    organizationId: ORG,
    role,
    name,
    description: null,
    isActive,
    permission: JSON.stringify({ residents: ['view'], leases: ['view', 'manage'] }),
    createdAt: new Date(0),
    updatedAt: new Date(0),
  });
  const roles = [customRole(LEASING_AGENT_ID, 'Leasing agent', true), customRole(RETIRED_ROLE_ID, 'Retired role', false)];
  const properties = [{ id: PROPERTY_A, organizationId: ORG, name: 'Brickstone', isArchived: false }];
  const organizationRole = {
    findUniqueOrThrow: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve(roles.find((r) => r.id === where.id)!)),
    findMany: jest.fn(({ where }: { where: { organizationId: string; role: { in: string[] } } }) =>
      Promise.resolve(roles.filter((r) => r.organizationId === where.organizationId && where.role.in.includes(r.role))),
    ),
  };
  const users: FakeUser[] = [];
  const accounts: { userId: string; providerId: string; password: string | null }[] = [];
  /** A user row as INVITEE_SELECT reads it: its sign-in accounts and membership count. */
  const withSignIn = (user: FakeUser | undefined) =>
    user
      ? {
          ...user,
          accounts: accounts
            .filter((account) => account.userId === user.id)
            .map(({ providerId, password }) => ({ providerId, password })),
          _count: { members: user.members.length },
        }
      : null;
  const residents: { organizationId: string; email: string }[] = [];

  const invitationMatches = (invitation: FakeInvitation, where: Record<string, unknown>) =>
    Object.entries(where).every(([field, value]) => invitation[field as keyof FakeInvitation] === value);
  const withOrganization = (invitation: FakeInvitation) => ({ ...invitation, organization: { name: ORGANIZATION_NAME } });

  const tx = {
    // lockCustomRole: `SELECT ... FROM "organization_roles" WHERE ... = ${organizationId} AND ... = ${roleId} FOR UPDATE`
    $queryRaw: jest.fn((sql: TemplateStringsArray, organizationId: string, roleId: string) =>
      Promise.resolve(
        sql.join('?').includes('"organization_roles"')
          ? roles.filter((r) => r.organizationId === organizationId && r.role === roleId).map(({ id }) => ({ id }))
          : [],
      ),
    ),
    organizationRole,
    property: {
      findMany: jest.fn(({ where }: { where: { organizationId: string; id: { in: string[] }; isArchived?: boolean } }) =>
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
    organization: { findUniqueOrThrow: jest.fn(() => Promise.resolve({ name: ORGANIZATION_NAME })) },
    member: {
      update: jest.fn(() => Promise.resolve({})),
      findFirst: jest.fn(({ where }: { where: { userId?: string } }) =>
        Promise.resolve(
          where.userId === admin.id
            ? {
                id: 'm-admin',
                role: actorRole,
                status: 'ACTIVE',
                propertyIds: actorPropertyIds,
                user: { ...admin, image: null, banned: false, residentAccount: null },
              }
            : null,
        ),
      ),
    },
    invitation: {
      findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(invitations.find((invitation) => invitationMatches(invitation, where)) ?? null),
      ),
      update: jest.fn(({ where, data }: { where: { id: string }; data: Partial<FakeInvitation> }) => {
        const invitation = invitations.find((candidate) => candidate.id === where.id)!;
        Object.assign(invitation, data);
        return Promise.resolve(invitation);
      }),
    },
    user: {
      findUnique: jest.fn(({ where }: { where: { email: string } }) =>
        Promise.resolve(withSignIn(users.find((user) => user.email === where.email))),
      ),
      create: jest.fn(({ data }: { data: Omit<FakeUser, 'id' | 'members'> }) => {
        const user = { ...data, id: `user-${users.length + 1}`, members: [] };
        users.push(user);
        return Promise.resolve(user);
      }),
      update: jest.fn(({ where, data }: { where: { id: string }; data: Partial<FakeUser> }) =>
        Promise.resolve(Object.assign(users.find((user) => user.id === where.id)!, data)),
      ),
    },
    account: {
      findFirst: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(accounts.find((account) => account.userId === where.userId) ?? null),
      ),
      create: jest.fn(({ data }: { data: { userId: string; providerId: string; password: string | null } }) => {
        accounts.push(data);
        return Promise.resolve(data);
      }),
    },
    resident: {
      findFirst: jest.fn(({ where }: { where: { organizationId: string; email: { equals: string } } }) =>
        Promise.resolve(
          residents.find(
            (resident) =>
              resident.organizationId === where.organizationId &&
              resident.email.toLowerCase() === where.email.equals.toLowerCase(),
          ) ?? null,
        ),
      ),
    },
  };

  const prisma = {
    organizationRole,
    invitation: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) => {
        const invitation = invitations.find((candidate) => candidate.id === where.id);
        return Promise.resolve(invitation ? withOrganization(invitation) : null);
      }),
      findMany: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(invitations.filter((invitation) => invitationMatches(invitation, where))),
      ),
    },
    user: { findUnique: tx.user.findUnique },
  };

  const organizationAuth = {
    runInTransaction: jest.fn((_organizationId: string, fn: (client: unknown) => Promise<unknown>) => fn(tx)),
    createInvitation: jest.fn((_headers: unknown, input: { organizationId: string; email: string; role: string }) => {
      const invitation: FakeInvitation = {
        ...input,
        id: `inv-${invitations.length + 1}`,
        status: 'pending',
        expiresAt: new Date(Date.now() + 7 * DAY_MS),
        createdAt: new Date(),
        propertyIds: [],
        user: { id: admin.id, name: admin.name },
      };
      invitations.push(invitation);
      return Promise.resolve(invitation);
    }),
    cancelInvitation: jest.fn((_headers: unknown, invitationId: string) => {
      invitations.find((invitation) => invitation.id === invitationId)!.status = 'canceled';
      return Promise.resolve();
    }),
    acceptInvitation: jest.fn((userId: string, invitationId: string) => {
      const invitation = invitations.find((candidate) => candidate.id === invitationId)!;
      invitation.status = 'accepted';
      return Promise.resolve({ id: 'm-new', organizationId: ORG, userId, role: invitation.role });
    }),
  };

  const auditEvents = { record: jest.fn().mockResolvedValue(undefined) };
  const sendInvitationEmail = jest.fn<Promise<void>, [InvitationEmailData]>(() => Promise.resolve());
  const service = new InvitationsService(
    prisma as never,
    { organizationId: ORG } as never,
    propertyScopeServiceFor(),
    organizationAuth as unknown as OrganizationAuthService,
    auditEvents as unknown as AuditEventsService,
    sendInvitationEmail,
  );

  const addInvitation = (overrides: Partial<FakeInvitation> = {}) => {
    const invitation: FakeInvitation = {
      id: `inv-${invitations.length + 1}`,
      organizationId: ORG,
      email: 'new.hire@example.com',
      role: 'member',
      status: 'pending',
      expiresAt: new Date(Date.now() + 3 * DAY_MS),
      createdAt: new Date(Date.now() - 4 * DAY_MS),
      propertyIds: [],
      user: { id: admin.id, name: admin.name },
      ...overrides,
    };
    invitations.push(invitation);
    return { invitation, token: createInvitationToken(invitation) };
  };

  /** A user with the given sign-in accounts: `password` for email and password, `google` for Google. */
  const addUserWith = (
    email: string,
    signIn: { password?: string | null; google?: boolean },
    members: FakeUser['members'] = [],
  ) => {
    const user: FakeUser = { id: `user-${users.length + 1}`, name: 'Existing Person', email, emailVerified: true, members };
    users.push(user);
    if (signIn.password !== undefined) {
      accounts.push({
        userId: user.id,
        providerId: 'credential',
        password: signIn.password === null ? null : `hashed:${signIn.password}`,
      });
    }
    if (signIn.google) accounts.push({ userId: user.id, providerId: 'google', password: null });
    return user;
  };
  const addUser = (email: string, members: FakeUser['members'] = [], password = 'existing-password') =>
    addUserWith(email, { password }, members);

  return {
    tx,
    organizationAuth,
    auditEvents,
    sendInvitationEmail,
    service,
    invitations,
    users,
    accounts,
    residents,
    addInvitation,
    addUser,
    addUserWith,
  };
}

describe('InvitationsService', () => {
  describe('custom roles and property limits', () => {
    it('invites with an active custom role and the properties the new member is limited to', async () => {
      const { tx, organizationAuth, auditEvents, service } = setup();

      const result = await service.createInvitation(
        admin,
        { email: 'agent@example.com', role: LEASING_AGENT_ID, propertyIds: [PROPERTY_A] },
        headers,
      );

      expect(organizationAuth.createInvitation).toHaveBeenCalledWith(headers, {
        organizationId: ORG,
        email: 'agent@example.com',
        role: LEASING_AGENT_ID,
      });
      expect(tx.invitation.update).toHaveBeenCalledWith({ where: { id: result.id }, data: { propertyIds: [PROPERTY_A] } });
      expect(result).toMatchObject({
        role: LEASING_AGENT_ID,
        roleName: 'Leasing agent',
        propertyAccess: {
          isLimited: true,
          propertyIds: [PROPERTY_A],
          properties: [{ id: PROPERTY_A, name: 'Brickstone', isArchived: false }],
        },
      });
      expect(auditEvents.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: AuditAction.INVITATION_CREATED,
          after: expect.objectContaining({
            role: LEASING_AGENT_ID,
            roleName: 'Leasing agent',
            propertyIds: [PROPERTY_A],
            propertyNames: ['Brickstone'],
          }) as object,
        }),
      );
    });

    it('refuses an inactive custom role, and one from another organization', async () => {
      const { organizationAuth, service } = setup();

      await expect(
        service.createInvitation(admin, { email: 'a@example.com', role: RETIRED_ROLE_ID }, headers),
      ).rejects.toThrow(new ConflictException(MEMBER_POLICY_MESSAGES.inactiveRole));
      await expect(
        service.createInvitation(admin, { email: 'b@example.com', role: '0b7e9c1d-2f3a-4b5c-8d6e-7f8091a2b3c4' }, headers),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(organizationAuth.createInvitation).not.toHaveBeenCalled();
    });

    it('refuses a property that does not exist, and properties beyond a limited inviter', async () => {
      const unknown = setup();
      await expect(
        unknown.service.createInvitation(
          admin,
          { email: 'a@example.com', role: 'member', propertyIds: ['0b7e9c1d-2f3a-4b5c-8d6e-7f8091a2b3c4'] },
          headers,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      const limited = setup({ actorPropertyIds: [PROPERTY_A] });
      // A limited inviter can't give every property.
      await expect(
        limited.service.createInvitation(admin, { email: 'b@example.com', role: 'member' }, headers),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        limited.service.createInvitation(admin, { email: 'c@example.com', role: 'member', propertyIds: [PROPERTY_A] }, headers),
      ).resolves.toMatchObject({ propertyAccess: { propertyIds: [PROPERTY_A] } });
    });

    it('moves the property limits onto the membership on accept', async () => {
      const { tx, auditEvents, service, addInvitation } = setup();
      const { token } = addInvitation({ role: LEASING_AGENT_ID, propertyIds: [PROPERTY_A] });

      await expect(service.acceptInvitation({ token, name: 'New Agent', password: 'a-strong-password' })).resolves.toMatchObject({
        role: LEASING_AGENT_ID,
        roleName: 'Leasing agent',
      });
      expect(tx.member.update).toHaveBeenCalledWith({ where: { id: 'm-new' }, data: { propertyIds: [PROPERTY_A] } });
      expect(auditEvents.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: AuditAction.INVITATION_ACCEPTED,
          after: expect.objectContaining({ propertyIds: [PROPERTY_A] }) as object,
        }),
      );
    });

    it('refuses to accept once the invited custom role is turned off or deleted', async () => {
      const off = setup();
      const retired = off.addInvitation({ role: RETIRED_ROLE_ID });
      await expect(off.service.acceptInvitation({ token: retired.token, name: 'Late Hire', password: 'a-strong-password' })).rejects.toThrow(
        new ConflictException(INVITATION_ROLE_MESSAGES.roleInactive),
      );

      const gone = setup();
      const deleted = gone.addInvitation({ role: '0b7e9c1d-2f3a-4b5c-8d6e-7f8091a2b3c4' });
      await expect(gone.service.acceptInvitation({ token: deleted.token, name: 'Late Hire', password: 'a-strong-password' })).rejects.toThrow(
        new ConflictException(INVITATION_ROLE_MESSAGES.roleGone),
      );
      expect(gone.organizationAuth.acceptInvitation).not.toHaveBeenCalled();
    });

    it('previews the organization id and the custom role name', async () => {
      const { service, addInvitation } = setup();
      const { token } = addInvitation({ role: LEASING_AGENT_ID });

      await expect(service.previewInvitation(token)).resolves.toMatchObject({
        organizationId: ORG,
        role: LEASING_AGENT_ID,
        roleName: 'Leasing agent',
      });
    });
  });

  describe('createInvitation', () => {
    it('invites through Better Auth and records it in the same transaction', async () => {
      const { tx, organizationAuth, auditEvents, service } = setup();

      const result = await service.createInvitation(admin, { email: '  New.Hire@Example.com ', role: 'member' }, headers);

      expect(result).toMatchObject({ email: 'new.hire@example.com', role: 'member', status: 'PENDING' });
      expect(organizationAuth.createInvitation).toHaveBeenCalledWith(headers, {
        organizationId: ORG,
        email: 'new.hire@example.com',
        role: 'member',
      });
      expect(auditEvents.record).toHaveBeenCalledWith(tx, {
        organizationId: ORG,
        action: AuditAction.INVITATION_CREATED,
        actor: admin,
        target: { type: 'INVITATION', id: result.id, label: 'new.hire@example.com' },
        after: {
          email: 'new.hire@example.com',
          role: 'member',
          roleName: 'Member',
          expiresAt: result.expiresAt.toISOString(),
          propertyIds: [],
          propertyNames: [],
        },
      });
    });

    it.each(['resident', 'parking_attendant'])(
      'refuses an email that belongs to a %s account, in any organization',
      async (role) => {
        const { organizationAuth, auditEvents, service, addUser } = setup();
        addUser('ana@example.com', [{ organizationId: 'org-elsewhere', role, status: 'ACTIVE' }]);

        const attempt = service.createInvitation(admin, { email: 'ana@example.com', role: 'member' }, headers);

        await expect(attempt).rejects.toThrow(new ConflictException(STAFF_EMAIL_MESSAGES.dedicatedAppAccount));
        expect(organizationAuth.createInvitation).not.toHaveBeenCalled();
        expect(auditEvents.record).not.toHaveBeenCalled();
      },
    );

    it('refuses the email of a tenant recorded in this organization', async () => {
      const { organizationAuth, service, residents } = setup();
      residents.push({ organizationId: ORG, email: 'Ana@Example.com' });

      await expect(
        service.createInvitation(admin, { email: 'ana@example.com', role: 'member' }, headers),
      ).rejects.toThrow(new ConflictException(STAFF_EMAIL_MESSAGES.residentRecord));
      expect(organizationAuth.createInvitation).not.toHaveBeenCalled();
    });

    it('refuses someone already on the team, sending a deactivated member to reactivation', async () => {
      const { service, addUser } = setup();
      addUser('on.team@example.com', [{ organizationId: ORG, role: 'member', status: 'ACTIVE' }]);
      addUser('turned.off@example.com', [{ organizationId: ORG, role: 'member', status: 'DEACTIVATED' }]);

      await expect(
        service.createInvitation(admin, { email: 'on.team@example.com', role: 'member' }, headers),
      ).rejects.toThrow(STAFF_EMAIL_MESSAGES.alreadyMember);
      await expect(
        service.createInvitation(admin, { email: 'turned.off@example.com', role: 'member' }, headers),
      ).rejects.toThrow(STAFF_EMAIL_MESSAGES.deactivatedMember);
    });

    it('lets staff of another organization be invited on the same email', async () => {
      const { organizationAuth, service, addUser } = setup();
      addUser('consultant@example.com', [{ organizationId: 'org-elsewhere', role: 'admin', status: 'ACTIVE' }]);

      await service.createInvitation(admin, { email: 'consultant@example.com', role: 'admin' }, headers);

      expect(organizationAuth.createInvitation).toHaveBeenCalled();
    });

    it('keeps one open invitation per email, expired or not', async () => {
      const { service, addInvitation } = setup();
      addInvitation({ email: 'pending@example.com' });
      addInvitation({ email: 'lapsed@example.com', expiresAt: new Date(Date.now() - DAY_MS) });

      await expect(
        service.createInvitation(admin, { email: 'pending@example.com', role: 'member' }, headers),
      ).rejects.toThrow(INVITATION_MESSAGES.alreadyInvited);
      await expect(
        service.createInvitation(admin, { email: 'lapsed@example.com', role: 'member' }, headers),
      ).rejects.toThrow(INVITATION_MESSAGES.expiredInvitationExists);
    });

    it('refuses a role above the inviter’s own', async () => {
      const { organizationAuth, service } = setup({ actorRole: 'member' });

      await expect(service.createInvitation(admin, { email: 'x@example.com', role: 'admin' }, headers)).rejects.toThrow(
        new ForbiddenException(MEMBER_POLICY_MESSAGES.roleAboveYourOwn),
      );
      expect(organizationAuth.createInvitation).not.toHaveBeenCalled();
    });
  });

  describe('resendInvitation', () => {
    it('moves the expiry 7 days out in the transaction, re-sends the email, and records both expiries', async () => {
      const { tx, organizationAuth, auditEvents, sendInvitationEmail, service, addInvitation } = setup();
      const { invitation } = addInvitation();
      const previousExpiry = invitation.expiresAt.toISOString();

      const result = await service.resendInvitation(admin, invitation.id);

      expect(result).toMatchObject({ id: invitation.id, status: 'PENDING' });
      expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now() + 7 * DAY_MS - 60_000);
      expect(tx.invitation.update).toHaveBeenCalledWith({
        where: { id: invitation.id },
        data: { expiresAt: result.expiresAt },
      });
      expect(sendInvitationEmail).toHaveBeenCalledWith({
        email: invitation.email,
        organization: { name: ORGANIZATION_NAME },
        invitation: { id: invitation.id, role: 'member', expiresAt: result.expiresAt },
        inviter: { user: { name: admin.name } },
      });
      expect(organizationAuth.runInTransaction).toHaveBeenCalledWith(ORG, expect.any(Function));
      expect(auditEvents.record).toHaveBeenCalledWith(tx, {
        organizationId: ORG,
        action: AuditAction.INVITATION_RESENT,
        actor: admin,
        target: { type: 'INVITATION', id: invitation.id, label: invitation.email },
        before: { expiresAt: previousExpiry },
        after: { expiresAt: result.expiresAt.toISOString() },
      });
    });

    it('revives an expired invitation instead of opening a second one', async () => {
      const { service, invitations, addInvitation } = setup();
      const { invitation } = addInvitation({ expiresAt: new Date(Date.now() - DAY_MS) });

      const result = await service.resendInvitation(admin, invitation.id);

      expect(result).toMatchObject({ id: invitation.id, status: 'PENDING' });
      expect(invitations).toHaveLength(1);
      expect(invitations[0].expiresAt).toEqual(result.expiresAt);
    });

    it('keeps the new expiry when the email sender returns', async () => {
      const { auditEvents, sendInvitationEmail, service, addInvitation } = setup();
      const { invitation } = addInvitation();

      await expect(service.resendInvitation(admin, invitation.id)).resolves.toMatchObject({ id: invitation.id });

      expect(sendInvitationEmail).toHaveBeenCalled();
      expect(auditEvents.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: AuditAction.INVITATION_RESENT }),
      );
    });

    it('refuses an invitation that was revoked or accepted', async () => {
      const { sendInvitationEmail, service, addInvitation } = setup();
      const revoked = addInvitation({ status: 'canceled' }).invitation;
      const accepted = addInvitation({ status: 'accepted', email: 'joined@example.com' }).invitation;

      await expect(service.resendInvitation(admin, revoked.id)).rejects.toBeInstanceOf(GoneException);
      await expect(service.resendInvitation(admin, accepted.id)).rejects.toBeInstanceOf(ConflictException);
      expect(sendInvitationEmail).not.toHaveBeenCalled();
    });
  });

  describe('revokeInvitation', () => {
    it('revokes through Better Auth, records it, and the emailed link stops working', async () => {
      const { tx, organizationAuth, auditEvents, service, addInvitation } = setup();
      const { invitation, token } = addInvitation();

      await expect(service.revokeInvitation(admin, invitation.id, headers)).resolves.toMatchObject({
        status: 'REVOKED',
      });
      expect(organizationAuth.cancelInvitation).toHaveBeenCalledWith(headers, invitation.id);
      expect(auditEvents.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: AuditAction.INVITATION_REVOKED,
          before: { status: 'pending', expiresAt: invitation.expiresAt.toISOString() },
          after: { status: 'canceled' },
        }),
      );

      await expect(service.previewInvitation(token)).rejects.toThrow(new GoneException(INVITATION_MESSAGES.revoked));
      await expect(service.acceptInvitation({ token, name: 'New Hire', password: 'a-strong-password' })).rejects.toThrow(
        new GoneException(INVITATION_MESSAGES.revoked),
      );
      expect(organizationAuth.acceptInvitation).not.toHaveBeenCalled();
    });

    it('cannot reach an invitation of another organization', async () => {
      const { organizationAuth, service, addInvitation } = setup();
      const { invitation } = addInvitation({ organizationId: 'org-elsewhere' });

      await expect(service.revokeInvitation(admin, invitation.id, headers)).rejects.toBeInstanceOf(NotFoundException);
      expect(organizationAuth.cancelInvitation).not.toHaveBeenCalled();
    });
  });

  describe('acceptInvitation', () => {
    it('creates the account with the chosen password and joins with the invited role', async () => {
      const { tx, organizationAuth, auditEvents, service, users, accounts, addInvitation } = setup();
      const { invitation, token } = addInvitation({ role: 'admin' });

      await expect(
        service.acceptInvitation({ token, name: 'New Hire', password: 'a-strong-password' }),
      ).resolves.toEqual({
        organizationId: ORG,
        organizationName: ORGANIZATION_NAME,
        email: 'new.hire@example.com',
        role: 'admin',
        roleName: 'Admin',
        isNewAccount: true,
      });

      const [created] = users;
      expect(created).toMatchObject({ email: 'new.hire@example.com', name: 'New Hire', emailVerified: true });
      expect(accounts.find((account) => account.userId === created.id)?.password).toBe('hashed:a-strong-password');
      expect(organizationAuth.runInTransaction).toHaveBeenCalledWith(ORG, expect.any(Function));
      expect(organizationAuth.acceptInvitation).toHaveBeenCalledWith(created.id, invitation.id);
      expect(auditEvents.record).toHaveBeenCalledWith(tx, {
        organizationId: ORG,
        action: AuditAction.INVITATION_ACCEPTED,
        actor: { id: created.id, name: 'New Hire', email: 'new.hire@example.com' },
        target: { type: 'MEMBER', id: 'm-new', label: 'New Hire <new.hire@example.com>' },
        before: { invitationId: invitation.id, status: 'pending' },
        after: { status: 'accepted', role: 'admin', roleName: 'Admin', isNewAccount: true, propertyIds: [] },
      });
    });

    it('asks a new account for a name', async () => {
      const { service, addInvitation } = setup();
      const { token } = addInvitation();

      await expect(service.acceptInvitation({ token, password: 'a-strong-password' })).rejects.toThrow(
        new BadRequestException(INVITATION_MESSAGES.nameRequired),
      );
    });

    it('confirms an existing account by its current password instead of replacing it', async () => {
      const { tx, organizationAuth, service, addInvitation, addUser } = setup();
      const existing = addUser('new.hire@example.com', [
        { organizationId: 'org-elsewhere', role: 'member', status: 'ACTIVE' },
      ]);
      const { token } = addInvitation();

      await expect(service.acceptInvitation({ token, password: 'wrong-password' })).rejects.toThrow(
        new UnauthorizedException(INVITATION_MESSAGES.wrongPassword),
      );
      await expect(service.acceptInvitation({ token, password: 'existing-password' })).resolves.toMatchObject({
        isNewAccount: false,
      });
      expect(tx.user.create).not.toHaveBeenCalled();
      expect(organizationAuth.acceptInvitation).toHaveBeenCalledWith(existing.id, expect.any(String));
    });

    it('refuses an expired invitation, and the preview says why', async () => {
      const { organizationAuth, service, addInvitation } = setup();
      const { token } = addInvitation({ expiresAt: new Date(Date.now() - 1000) });

      await expect(service.acceptInvitation({ token, name: 'Late', password: 'a-strong-password' })).rejects.toThrow(
        new GoneException(INVITATION_MESSAGES.expired),
      );
      await expect(service.previewInvitation(token)).rejects.toThrow(INVITATION_MESSAGES.expired);
      expect(organizationAuth.acceptInvitation).not.toHaveBeenCalled();
    });

    it('refuses a tampered link and one sent before a resend', async () => {
      const { service, addInvitation } = setup();
      const { invitation, token } = addInvitation();
      const forged = `${invitation.id}.${'A'.repeat(43)}`;
      const beforeResend = createInvitationToken({ id: invitation.id, expiresAt: new Date(0) });

      for (const attempt of [forged, beforeResend, invitation.id, `${token}x`]) {
        await expect(
          service.acceptInvitation({ token: attempt, name: 'Eve', password: 'a-strong-password' }),
        ).rejects.toThrow(new NotFoundException(INVITATION_MESSAGES.invalidLink));
      }
    });

    it('refuses an email that became a tenant or parking attendant account after the invite', async () => {
      const { organizationAuth, service, addInvitation, addUser } = setup();
      addUser('new.hire@example.com', [{ organizationId: ORG, role: 'resident', status: 'ACTIVE' }]);
      const { token } = addInvitation();

      await expect(service.acceptInvitation({ token, password: 'existing-password' })).rejects.toThrow(
        STAFF_EMAIL_MESSAGES.dedicatedAppAccount,
      );
      expect(organizationAuth.acceptInvitation).not.toHaveBeenCalled();
    });
  });

  describe('accepting without a usable password', () => {
    it('tells a wrong password apart from an account that has none', async () => {
      const { organizationAuth, service, addInvitation, addUser, addUserWith } = setup();
      addUser('pat@example.com');
      const withPassword = addInvitation({ email: 'pat@example.com' });
      addUserWith('gia@example.com', { google: true }, [{ organizationId: 'org-elsewhere', role: 'member', status: 'ACTIVE' }]);
      const googleOnly = addInvitation({ email: 'gia@example.com' });

      const wrong = await service.acceptInvitation({ token: withPassword.token, password: 'wrong-password' }).catch((e: unknown) => e);
      const none = await service.acceptInvitation({ token: googleOnly.token, password: 'any-password' }).catch((e: unknown) => e);

      expect(wrong).toBeInstanceOf(UnauthorizedException);
      expect((wrong as UnauthorizedException).getResponse()).toMatchObject({
        code: INVITATION_ERROR_CODES.wrongPassword,
        message: INVITATION_MESSAGES.wrongPassword,
      });
      expect(none).toBeInstanceOf(BadRequestException);
      expect((none as BadRequestException).getResponse()).toMatchObject({
        code: INVITATION_ERROR_CODES.noPassword,
        message: INVITATION_MESSAGES.noPassword,
      });
      expect(INVITATION_MESSAGES.noPassword).not.toBe(INVITATION_MESSAGES.wrongPassword);
      expect(organizationAuth.acceptInvitation).not.toHaveBeenCalled();
    });

    it('says an invited login whose password was never set has none', async () => {
      const { service, addInvitation, addUserWith } = setup();
      addUserWith('owner@example.com', { password: null }, [{ organizationId: 'org-elsewhere', role: 'owner', status: 'ACTIVE' }]);
      const { token } = addInvitation({ email: 'owner@example.com' });

      await expect(service.acceptInvitation({ token, password: 'any-password' })).rejects.toThrow(INVITATION_MESSAGES.noPassword);
    });

    it('asks a password account for its password when none was sent', async () => {
      const { service, addInvitation, addUser } = setup();
      addUser('pat@example.com');
      const { token } = addInvitation({ email: 'pat@example.com' });

      await expect(service.acceptInvitation({ token })).rejects.toThrow(
        new BadRequestException(INVITATION_MESSAGES.passwordRequired),
      );
    });
  });

  describe('accepting while signed in', () => {
    it('joins as the signed-in invitee with no password', async () => {
      const { tx, organizationAuth, auditEvents, service, addInvitation, addUserWith } = setup();
      const gia = addUserWith('gia@example.com', { google: true });
      const { invitation, token } = addInvitation({ email: 'gia@example.com' });

      await expect(service.acceptInvitation({ token }, { id: gia.id })).resolves.toMatchObject({
        organizationId: ORG,
        email: 'gia@example.com',
        role: 'member',
        isNewAccount: false,
      });
      expect(organizationAuth.acceptInvitation).toHaveBeenCalledWith(gia.id, invitation.id);
      expect(tx.user.create).not.toHaveBeenCalled();
      expect(auditEvents.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ action: AuditAction.INVITATION_ACCEPTED, actor: expect.objectContaining({ id: gia.id }) as object }),
      );
    });

    it('still asks for the password when the session belongs to someone else', async () => {
      const { organizationAuth, service, addInvitation, addUser } = setup();
      addUser('pat@example.com');
      const { token } = addInvitation({ email: 'pat@example.com' });

      await expect(service.acceptInvitation({ token }, { id: admin.id })).rejects.toThrow(INVITATION_MESSAGES.passwordRequired);
      expect(organizationAuth.acceptInvitation).not.toHaveBeenCalled();
    });

    it('marks the email verified, which Better Auth needs before accepting', async () => {
      const { tx, service, addInvitation, addUserWith } = setup();
      const gia = addUserWith('gia@example.com', { google: true });
      gia.emailVerified = false;
      const { token } = addInvitation({ email: 'gia@example.com' });

      await service.acceptInvitation({ token }, { id: gia.id });
      expect(tx.user.update).toHaveBeenCalledWith({ where: { id: gia.id }, data: { emailVerified: true } });
    });
  });

  describe('a leftover user row with no way to sign in', () => {
    it('reads as a new account and becomes the invitee’s on accept', async () => {
      const { tx, organizationAuth, service, users, accounts, addInvitation, addUserWith } = setup();
      const leftover = addUserWith('fresh@example.com', {});
      const { token } = addInvitation({ email: 'fresh@example.com' });

      await expect(service.previewInvitation(token)).resolves.toMatchObject({ hasAccount: false, hasPassword: false });
      await expect(
        service.acceptInvitation({ token, name: 'fresh person', password: 'a-strong-password' }),
      ).resolves.toMatchObject({ isNewAccount: true });

      expect(tx.user.create).not.toHaveBeenCalled();
      expect(users).toEqual([expect.objectContaining({ id: leftover.id, name: 'Fresh Person', emailVerified: true })]);
      expect(accounts).toEqual([
        expect.objectContaining({ userId: leftover.id, providerId: 'credential', password: 'hashed:a-strong-password' }),
      ]);
      expect(organizationAuth.acceptInvitation).toHaveBeenCalledWith(leftover.id, expect.any(String));
    });
  });

  describe('previewInvitation', () => {
    it('shows the organization for a new email, which sets a password or joins with Google', async () => {
      const { service, addInvitation } = setup();
      const fresh = addInvitation({ email: 'fresh@example.com', role: 'admin' });

      await expect(service.previewInvitation(fresh.token)).resolves.toEqual({
        organizationId: ORG,
        email: 'fresh@example.com',
        role: 'admin',
        roleName: 'Admin',
        organizationName: ORGANIZATION_NAME,
        expiresAt: fresh.invitation.expiresAt,
        hasAccount: false,
        hasPassword: false,
        hasGoogle: false,
        googleEnabled: true,
        signedIn: false,
      });
    });

    it('tells a password account from a Google-only one', async () => {
      const { service, addInvitation, addUser, addUserWith } = setup();
      addUser('pat@example.com');
      addUserWith('both@example.com', { password: 'existing-password', google: true });
      addUserWith('gia@example.com', { google: true }, [{ organizationId: 'org-elsewhere', role: 'member', status: 'ACTIVE' }]);

      await expect(service.previewInvitation(addInvitation({ email: 'pat@example.com' }).token)).resolves.toMatchObject({
        hasAccount: true,
        hasPassword: true,
        hasGoogle: false,
      });
      await expect(service.previewInvitation(addInvitation({ email: 'both@example.com' }).token)).resolves.toMatchObject({
        hasAccount: true,
        hasPassword: true,
        hasGoogle: true,
      });
      await expect(service.previewInvitation(addInvitation({ email: 'gia@example.com' }).token)).resolves.toMatchObject({
        hasAccount: true,
        hasPassword: false,
        hasGoogle: true,
      });
    });

    it('says whether the caller is already signed in as the invited email', async () => {
      const { service, addInvitation, addUserWith } = setup();
      const gia = addUserWith('gia@example.com', { google: true });
      const { token } = addInvitation({ email: 'gia@example.com' });

      await expect(service.previewInvitation(token, { id: gia.id })).resolves.toMatchObject({ signedIn: true });
      await expect(service.previewInvitation(token, { id: admin.id })).resolves.toMatchObject({ signedIn: false });
      await expect(service.previewInvitation(token)).resolves.toMatchObject({ signedIn: false });
    });
  });

  describe('getPendingInvitations', () => {
    it('lists open invitations of this organization, marking the expired ones', async () => {
      const { service, addInvitation } = setup();
      addInvitation({ email: 'live@example.com' });
      addInvitation({ email: 'lapsed@example.com', expiresAt: new Date(Date.now() - DAY_MS) });
      addInvitation({ email: 'done@example.com', status: 'accepted' });
      addInvitation({ email: 'other-org@example.com', organizationId: 'org-elsewhere' });

      const pending = await service.getPendingInvitations();

      expect(pending.map(({ email, status }) => ({ email, status }))).toEqual([
        { email: 'live@example.com', status: 'PENDING' },
        { email: 'lapsed@example.com', status: 'EXPIRED' },
      ]);
    });
  });
});
