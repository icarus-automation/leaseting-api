import { ForbiddenException, NotFoundException } from '@nestjs/common';

import { AccessContextService } from '../../core/auth/access-context.service';
import { ALL_PERMISSIONS, permissionsOf } from '../../core/auth/permissions';
import { PropertyScope } from '../../core/auth/property-scope';
import type { AccountPasswordService } from './account-password.service';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

describe('UsersController', () => {
  const EVERY_PROPERTY = { isLimited: false, propertyIds: [], properties: [] };
  const usersService = {
    getAllUsers: jest.fn(),
    findUserById: jest.fn(),
    getPropertyAccess: jest.fn().mockResolvedValue(EVERY_PROPERTY),
  };
  const accountPassword = {
    hasPassword: jest.fn().mockResolvedValue(true),
    addPassword: jest.fn().mockResolvedValue(undefined),
  };

  const controllerFor = (membership: { role: string; propertyIds?: string[] } | null) => {
    const prisma = {
      member: { findFirst: jest.fn().mockResolvedValue(membership && { status: 'ACTIVE', propertyIds: [], ...membership }) },
    };
    return new UsersController(
      usersService as unknown as UsersService,
      new AccessContextService(prisma as never),
      accountPassword as unknown as AccountPasswordService,
    );
  };

  const getCurrentUser = (
    membership: { role: string; propertyIds?: string[] } | null,
    user: { name: string; role: string } = { name: 'Ada', role: 'user' },
  ) => {
    const session = {
      user: { id: 'u1', email: 'ada@example.com', image: null, ...user },
      session: { activeOrganizationId: 'org-1' },
    };
    return controllerFor(membership).getCurrentUser(session as never, { session } as never);
  };

  const staffRequest = (activeOrganizationId: string | null = 'org-1') =>
    ({ session: { user: { id: 'u1' }, session: { activeOrganizationId } } }) as never;

  beforeEach(() => jest.clearAllMocks());

  it('delegates listing to the service, scoped to the active organization', async () => {
    const users = [{ id: 'user-1' }];
    usersService.getAllUsers.mockResolvedValue(users);

    await expect(controllerFor({ role: 'admin' }).getAllUsers(staffRequest())).resolves.toBe(users);
    expect(usersService.getAllUsers).toHaveBeenCalledWith('org-1');
  });

  it('throws NotFound for an unknown user id, or one outside the active organization', async () => {
    usersService.findUserById.mockResolvedValue(null);

    await expect(controllerFor({ role: 'admin' }).findUserById('missing', staffRequest())).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(usersService.findUserById).toHaveBeenCalledWith('missing', 'org-1');
  });

  it('refuses to list users without an active organization', async () => {
    await expect(controllerFor({ role: 'admin' }).getAllUsers(staffRequest(null))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(usersService.getAllUsers).not.toHaveBeenCalled();
  });

  it('labels a tenant membership as the tenant audience', async () => {
    await expect(getCurrentUser({ role: 'resident' })).resolves.toMatchObject({
      audience: 'resident',
      organizationRole: 'resident',
    });
  });

  it('returns the account display name for a parking attendant', async () => {
    await expect(getCurrentUser({ role: 'parking_attendant' }, { name: 'Ana Reyes', role: 'user' })).resolves.toMatchObject({
      displayName: 'Ana Reyes',
      organizationRole: 'parking_attendant',
      audience: 'parking',
    });
  });

  it('reports the property limits of the active organization', async () => {
    const limited = { isLimited: true, propertyIds: ['property-a'], properties: [] };
    usersService.getPropertyAccess.mockResolvedValueOnce(limited);

    await expect(getCurrentUser({ role: 'member', propertyIds: ['property-a'] })).resolves.toMatchObject({
      propertyAccess: limited,
    });
    const [organizationId, scope] = usersService.getPropertyAccess.mock.calls[0] as [string, PropertyScope];
    expect(organizationId).toBe('org-1');
    expect(scope.propertyIds).toEqual(['property-a']);
  });

  it('says whether the caller has a password, so settings can offer to add one', async () => {
    accountPassword.hasPassword.mockResolvedValueOnce(false);

    await expect(getCurrentUser({ role: 'member' })).resolves.toMatchObject({ hasPassword: false });
    expect(accountPassword.hasPassword).toHaveBeenCalledWith('u1');
    await expect(getCurrentUser({ role: 'member' })).resolves.toMatchObject({ hasPassword: true });
  });

  it("adds a password to the caller's own account only", async () => {
    const request = { headers: { authorization: 'Bearer token' } };
    const session = { user: { id: 'u1' }, session: { activeOrganizationId: 'org-1' } };

    await expect(
      controllerFor({ role: 'member' }).addPassword({ newPassword: 'a-strong-password' }, session as never, request as never),
    ).resolves.toEqual({ hasPassword: true });
    expect(accountPassword.addPassword).toHaveBeenCalledWith('u1', request.headers, 'a-strong-password');
  });

  describe('permissions for each seeded account', () => {
    it.each(['owner', 'admin'])('gives the %s every permission', async (role) => {
      const me = await getCurrentUser({ role });

      expect(me.permissions).toEqual(ALL_PERMISSIONS);
      expect(me.permissions).toEqual(expect.arrayContaining(['payments:void', 'organization:update']));
    });

    it('gives a member their day-to-day permissions only', async () => {
      const me = await getCurrentUser({ role: 'member' });

      expect(me.permissions).toEqual(permissionsOf('member'));
      expect(me.permissions).toEqual(expect.arrayContaining(['bills:manage', 'payments:view']));
      expect(me.permissions).not.toEqual(expect.arrayContaining(['payments:void']));
    });

    it.each(['resident', 'parking_attendant'])('gives the %s app account no permissions', async (role) => {
      await expect(getCurrentUser({ role })).resolves.toMatchObject({ permissions: [] });
    });

    it('gives the platform super admin, who has no membership, no organization permissions', async () => {
      await expect(getCurrentUser(null, { name: 'Super Admin', role: 'admin' })).resolves.toMatchObject({
        role: 'admin',
        organizationRole: null,
        audience: 'staff',
        permissions: [],
      });
    });
  });
});
