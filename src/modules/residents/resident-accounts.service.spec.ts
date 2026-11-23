import { ConflictException, UnprocessableEntityException } from '@nestjs/common';

import { ResidentAccountStatus } from '@prisma/client';

import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ResidentAccountsService } from './resident-accounts.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

jest.mock('../../core/auth/provisioning', () => ({
  createCredentialUser: jest.fn().mockResolvedValue({ id: 'user-1' }),
}));

jest.mock('better-auth/crypto', () => ({
  hashPassword: jest.fn().mockResolvedValue('hashed'),
}));

jest.mock('../../common/utils/temporary-password.util', () => ({
  generateTemporaryPassword: () => 'temp-password-value',
}));

describe('ResidentAccountsService', () => {
  const tx = {
    $executeRaw: jest.fn(),
    member: { create: jest.fn() },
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
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };

  const service = new ResidentAccountsService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
    audit as never,
  );

  const resident = {
    id: 'resident-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: null,
    isArchived: false,
  };

  beforeEach(() => jest.clearAllMocks());

  it('reports inactive access when no account exists', async () => {
    client.resident.findFirst.mockResolvedValue(resident);
    client.residentAccount.findUnique.mockResolvedValue(null);

    await expect(service.getPortalAccess('resident-1')).resolves.toEqual({
      residentId: 'resident-1',
      status: 'INACTIVE',
      email: null,
      mustChangePassword: false,
    });
  });

  it('returns the one-time password only from activate', async () => {
    client.resident.findFirst.mockResolvedValue(resident);
    client.residentAccount.findUnique.mockResolvedValue(null);

    const result = await service.activateAccess('resident-1', ' ada@example.com ');

    expect(result.temporaryPassword).toBe('temp-password-value');
    expect(result.status).toBe('MUST_CHANGE_PASSWORD');
    expect(tx.member.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ role: 'resident' }) as object }),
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

    await expect(service.activateAccess('resident-1', 'taken@example.com')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('resets access with a new one-time password and revokes sessions', async () => {
    client.resident.findFirst.mockResolvedValue({ ...resident, email: 'ada@example.com' });
    client.residentAccount.findUnique.mockResolvedValue({ id: 'acc-1', userId: 'user-1' });

    const result = await service.resetAccess('resident-1');

    expect(result.temporaryPassword).toBe('temp-password-value');
    expect(tx.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect(tx.residentAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ mustChangePassword: true }) as object,
      }),
    );
  });

  it('disables access without deleting the tenant account', async () => {
    client.resident.findFirst.mockResolvedValue({ ...resident, email: 'ada@example.com' });
    client.residentAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      userId: 'user-1',
      mustChangePassword: false,
    });

    const result = await service.disableAccess('resident-1');

    expect(result.status).toBe('DISABLED');
    expect(result.temporaryPassword).toBeUndefined();
    expect(tx.session.deleteMany).toHaveBeenCalled();
  });

  it('reactivates a disabled account without issuing a new password', async () => {
    client.resident.findFirst.mockResolvedValue({ ...resident, email: 'ada@example.com' });
    client.residentAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      userId: 'user-1',
      status: ResidentAccountStatus.DISABLED,
      mustChangePassword: false,
    });
    tx.residentAccount.update.mockResolvedValue({
      status: ResidentAccountStatus.ACTIVE,
      mustChangePassword: false,
    });

    const result = await service.reactivateAccess('resident-1');

    expect(result.status).toBe('ACTIVE');
    expect(result.temporaryPassword).toBeUndefined();
    expect(tx.residentAccount.update).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'RESIDENT_ACCESS_CHANGED',
        propertyId: null,
      }),
    );
    expect((audit.record.mock.calls[0] as [unknown, { target: { type: string; id: string } }])[1].target).toMatchObject({
      type: 'RESIDENT',
      id: 'resident-1',
    });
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
        mustChangePassword: false,
        appAccountDeletedAt: deletedAt,
      });
    });

    it('gets a fresh login with a new temporary password, and the deletion is cleared', async () => {
      client.resident.findFirst.mockResolvedValue(deleted);
      client.residentAccount.findUnique.mockResolvedValue(null);
      client.lease.findFirst.mockResolvedValue({ unit: { propertyId: 'property-1' } });
      (createCredentialUser as jest.Mock).mockResolvedValueOnce({ id: 'user-2' });

      const result = await service.activateAccess('resident-1', 'ada@example.com');

      expect(result).toMatchObject({
        status: 'MUST_CHANGE_PASSWORD',
        mustChangePassword: true,
        temporaryPassword: 'temp-password-value',
        appAccountDeletedAt: null,
      });
      expect(createCredentialUser).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ email: 'ada@example.com', password: 'temp-password-value' }),
      );
      expect(tx.residentAccount.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'user-2', mustChangePassword: true }) as object,
      });
      expect(tx.resident.update).toHaveBeenCalledWith({
        where: { id: 'resident-1' },
        data: { email: 'ada@example.com', appAccountDeletedAt: null },
      });
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'RESIDENT_ACCESS_CHANGED',
          propertyId: 'property-1',
          before: { status: 'Deleted by tenant' },
          after: { status: 'Must change password' },
        }),
      );
    });
  });
});
