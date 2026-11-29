import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { ResidentAccountStatus } from '@prisma/client';

import { requestPasswordReset } from '../../core/auth/request-password-reset';
import { sendTenantInvite } from '../../core/auth/set-password-link';
import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ResidentAccountsService } from './resident-accounts.service';

jest.mock('../../core/auth/organization-auth.service', () => ({
  OrganizationAuthService: class OrganizationAuthService {},
}));
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { PASSWORD_RESET_MESSAGES } from '../members/member-policy';

jest.mock('../../core/auth/provisioning', () => ({
  createCredentialUser: jest.fn().mockResolvedValue({ id: 'user-1' }),
}));

jest.mock('../../core/auth/set-password-link', () => ({
  sendTenantInvite: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../core/auth/request-password-reset', () => ({
  requestPasswordReset: jest.fn().mockResolvedValue(undefined),
}));

describe('ResidentAccountsService', () => {
  const tx = {
    $executeRaw: jest.fn(),
    member: { create: jest.fn(), findFirst: jest.fn() },
    residentAccount: { create: jest.fn(), update: jest.fn() },
    resident: { update: jest.fn() },
    account: { updateMany: jest.fn() },
    session: { deleteMany: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)) };
  const client = {
    resident: { findFirst: jest.fn() },
    residentAccount: { findUnique: jest.fn(), update: jest.fn() },
    lease: { findFirst: jest.fn() },
    unitOwnership: { findFirst: jest.fn() },
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const organizationAuth = {
    runInTransaction: jest.fn((_organizationId: string, fn: (client: typeof tx) => unknown) => fn(tx)),
  };

  const service = new ResidentAccountsService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
    audit as never,
    organizationAuth as never,
  );

  const resident = {
    id: 'resident-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: null,
    isArchived: false,
    appAccountDeletedAt: null,
  };
  const actor = { id: 'staff-1', name: 'Olive Owner', email: 'olive@example.com' };
  const activeAccount = {
    id: 'acc-1',
    userId: 'user-1',
    status: ResidentAccountStatus.ACTIVE,
    user: { accounts: [{ password: 'hashed' }] },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    organizationAuth.runInTransaction.mockImplementation((_organizationId: string, fn: (client: typeof tx) => unknown) =>
      fn(tx),
    );
  });

  it('reports inactive access when no account exists', async () => {
    client.resident.findFirst.mockResolvedValue(resident);
    client.residentAccount.findUnique.mockResolvedValue(null);

    await expect(service.getPortalAccess('resident-1')).resolves.toEqual({
      residentId: 'resident-1',
      status: 'INACTIVE',
      email: null,
      appAccountDeletedAt: null,
    });
  });

  it('invites a tenant without a temporary password', async () => {
    client.resident.findFirst.mockResolvedValue(resident);
    client.residentAccount.findUnique.mockResolvedValue(null);

    const result = await service.activateAccess('resident-1', ' ada@example.com ');

    expect(result).toEqual({
      residentId: 'resident-1',
      status: 'INVITED',
      email: 'ada@example.com',
      appAccountDeletedAt: null,
    });
    expect(result).not.toHaveProperty('temporaryPassword');
    expect(result).not.toHaveProperty('mustChangePassword');
    expect(createCredentialUser).toHaveBeenCalledWith(tx, {
      name: 'Ada Lovelace',
      email: 'ada@example.com',
    });
    expect(sendTenantInvite).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ email: 'ada@example.com', userId: 'user-1' }),
    );
  });

  it('rejects a second activation', async () => {
    client.resident.findFirst.mockResolvedValue(resident);
    client.residentAccount.findUnique.mockResolvedValue({ id: 'acc-1' });

    await expect(service.activateAccess('resident-1', 'ada@example.com')).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects archived tenants', async () => {
    client.resident.findFirst.mockResolvedValue({ ...resident, isArchived: true });

    await expect(service.activateAccess('resident-1', 'ada@example.com')).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('rejects a duplicate email', async () => {
    client.resident.findFirst.mockResolvedValue(resident);
    client.residentAccount.findUnique.mockResolvedValue(null);
    (createCredentialUser as jest.Mock).mockRejectedValueOnce(new ConflictException('Email already in use'));

    await expect(service.activateAccess('resident-1', 'taken@example.com')).rejects.toBeInstanceOf(ConflictException);
  });

  it('emails a reset link for an active tenant and returns no password', async () => {
    client.resident.findFirst.mockResolvedValue({ ...resident, email: 'ada@example.com' });
    client.residentAccount.findUnique.mockResolvedValue(activeAccount);
    tx.member.findFirst.mockImplementation(({ where }: { where: { userId?: string; id?: string } }) => {
      if (where.userId === actor.id) {
        return { id: 'member-staff', role: 'owner', status: 'ACTIVE', user: { id: actor.id, accounts: [{ password: 'x' }] } };
      }
      if (where.userId === 'user-1') return { id: 'member-resident' };
      return {
        id: 'member-resident',
        role: 'resident',
        status: 'ACTIVE',
        user: { id: 'user-1', email: 'ada@example.com', name: 'Ada Lovelace', accounts: [{ password: 'hashed' }], residentAccount: { status: 'ACTIVE' }, banned: false },
      };
    });

    const result = await service.resetAccess('resident-1', actor);

    expect(result.status).toBe('ACTIVE');
    expect(result).not.toHaveProperty('temporaryPassword');
    expect(requestPasswordReset).toHaveBeenCalledWith('ada@example.com');
    expect(tx.account.updateMany).not.toHaveBeenCalled();
  });

  it('tells the caller to resend the invite when the tenant has not set a password', async () => {
    client.resident.findFirst.mockResolvedValue({ ...resident, email: 'ada@example.com' });
    client.residentAccount.findUnique.mockResolvedValue({
      ...activeAccount,
      user: { accounts: [{ password: null }] },
    });
    tx.member.findFirst.mockImplementation(({ where }: { where: { userId?: string } }) => {
      if (where.userId === actor.id) {
        return { id: 'member-staff', role: 'owner', status: 'ACTIVE', user: { id: actor.id, accounts: [{ password: 'x' }] } };
      }
      if (where.userId === 'user-1') return { id: 'member-resident' };
      return {
        id: 'member-resident',
        role: 'resident',
        status: 'ACTIVE',
        user: {
          id: 'user-1',
          email: 'ada@example.com',
          name: 'Ada Lovelace',
          accounts: [{ password: null }],
          residentAccount: { status: 'ACTIVE' },
          banned: false,
        },
      };
    });

    await expect(service.resetAccess('resident-1', actor)).rejects.toThrow(PASSWORD_RESET_MESSAGES.invited);
    expect(requestPasswordReset).not.toHaveBeenCalled();
  });

  it('disables access without deleting the tenant account', async () => {
    client.resident.findFirst.mockResolvedValue({ ...resident, email: 'ada@example.com' });
    client.residentAccount.findUnique.mockResolvedValue(activeAccount);

    const result = await service.disableAccess('resident-1');

    expect(result.status).toBe('DISABLED');
    expect(result).not.toHaveProperty('temporaryPassword');
    expect(tx.session.deleteMany).toHaveBeenCalled();
  });

  it('reactivates a disabled account without issuing a new password', async () => {
    client.resident.findFirst.mockResolvedValue({ ...resident, email: 'ada@example.com' });
    client.residentAccount.findUnique.mockResolvedValue({
      ...activeAccount,
      status: ResidentAccountStatus.DISABLED,
    });
    tx.residentAccount.update.mockResolvedValue({
      status: ResidentAccountStatus.ACTIVE,
      disabledAt: null,
    });

    const result = await service.reactivateAccess('resident-1');

    expect(result.status).toBe('ACTIVE');
    expect(result).not.toHaveProperty('temporaryPassword');
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'RESIDENT_ACCESS_CHANGED', propertyId: null }),
    );
  });

  describe('a tenant who deleted their app account', () => {
    const deletedAt = new Date('2026-11-17T02:15:00.000Z');
    const deleted = { ...resident, email: 'ada@example.com', appAccountDeletedAt: deletedAt };

    it('reads as having no login, with when they deleted it', async () => {
      client.resident.findFirst.mockResolvedValue(deleted);
      client.residentAccount.findUnique.mockResolvedValue(null);

      await expect(service.getPortalAccess('resident-1')).resolves.toEqual({
        residentId: 'resident-1',
        status: 'INACTIVE',
        email: 'ada@example.com',
        appAccountDeletedAt: deletedAt,
      });
    });

    it('gets a fresh invite, and the deletion is cleared', async () => {
      client.resident.findFirst.mockResolvedValue(deleted);
      client.residentAccount.findUnique.mockResolvedValue(null);
      client.lease.findFirst.mockResolvedValue({ unit: { propertyId: 'property-1', unitNo: '102', property: { name: 'Brickstone' } } });
      (createCredentialUser as jest.Mock).mockResolvedValueOnce({ id: 'user-2' });

      const result = await service.activateAccess('resident-1', 'ada@example.com');

      expect(result).toEqual({
        residentId: 'resident-1',
        status: 'INVITED',
        email: 'ada@example.com',
        appAccountDeletedAt: null,
      });
      expect(createCredentialUser).toHaveBeenCalledWith(tx, { name: 'Ada Lovelace', email: 'ada@example.com' });
      expect(tx.residentAccount.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'user-2', status: ResidentAccountStatus.ACTIVE }) as object,
      });
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          before: { status: 'Deleted by tenant' },
          after: { status: 'Invited' },
        }),
      );
    });
  });
});
