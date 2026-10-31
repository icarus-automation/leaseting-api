import { ConflictException, UnprocessableEntityException } from '@nestjs/common';

import { TenantAccountStatus } from '@prisma/client';

import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { TenantAccountsService } from './tenant-accounts.service';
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

describe('TenantAccountsService', () => {
  const tx = {
    $executeRaw: jest.fn(),
    member: { create: jest.fn() },
    tenantAccount: { create: jest.fn(), update: jest.fn() },
    tenant: { update: jest.fn() },
    account: { updateMany: jest.fn() },
    session: { deleteMany: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)) };
  const client = {
    tenant: { findFirst: jest.fn() },
    tenantAccount: { findUnique: jest.fn(), update: jest.fn() },
  };

  const service = new TenantAccountsService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
  );

  const tenant = {
    id: 'tenant-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: null,
    isArchived: false,
  };

  beforeEach(() => jest.clearAllMocks());

  it('reports inactive access when no account exists', async () => {
    client.tenant.findFirst.mockResolvedValue(tenant);
    client.tenantAccount.findUnique.mockResolvedValue(null);

    await expect(service.getPortalAccess('tenant-1')).resolves.toEqual({
      tenantId: 'tenant-1',
      status: 'INACTIVE',
      email: null,
      mustChangePassword: false,
    });
  });

  it('returns the one-time password only from activate', async () => {
    client.tenant.findFirst.mockResolvedValue(tenant);
    client.tenantAccount.findUnique.mockResolvedValue(null);

    const result = await service.activateAccess('tenant-1', ' ada@example.com ');

    expect(result.temporaryPassword).toBe('temp-password-value');
    expect(result.status).toBe('MUST_CHANGE_PASSWORD');
    expect(tx.member.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ role: 'tenant' }) as object }),
    );
  });

  it('rejects a second activation', async () => {
    client.tenant.findFirst.mockResolvedValue(tenant);
    client.tenantAccount.findUnique.mockResolvedValue({ id: 'acc-1' });

    await expect(service.activateAccess('tenant-1', 'ada@example.com')).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects archived tenants', async () => {
    client.tenant.findFirst.mockResolvedValue({ ...tenant, isArchived: true });

    await expect(service.activateAccess('tenant-1', 'ada@example.com')).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('rejects a duplicate email', async () => {
    client.tenant.findFirst.mockResolvedValue(tenant);
    client.tenantAccount.findUnique.mockResolvedValue(null);
    (createCredentialUser as jest.Mock).mockRejectedValueOnce(new ConflictException('Email already in use'));

    await expect(service.activateAccess('tenant-1', 'taken@example.com')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('resets access with a new one-time password and revokes sessions', async () => {
    client.tenant.findFirst.mockResolvedValue({ ...tenant, email: 'ada@example.com' });
    client.tenantAccount.findUnique.mockResolvedValue({ id: 'acc-1', userId: 'user-1' });

    const result = await service.resetAccess('tenant-1');

    expect(result.temporaryPassword).toBe('temp-password-value');
    expect(tx.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect(tx.tenantAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ mustChangePassword: true }) as object,
      }),
    );
  });

  it('disables access without deleting the tenant account', async () => {
    client.tenant.findFirst.mockResolvedValue({ ...tenant, email: 'ada@example.com' });
    client.tenantAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      userId: 'user-1',
      mustChangePassword: false,
    });

    const result = await service.disableAccess('tenant-1');

    expect(result.status).toBe('DISABLED');
    expect(result.temporaryPassword).toBeUndefined();
    expect(tx.session.deleteMany).toHaveBeenCalled();
  });

  it('reactivates a disabled account without issuing a new password', async () => {
    client.tenant.findFirst.mockResolvedValue({ ...tenant, email: 'ada@example.com' });
    client.tenantAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      userId: 'user-1',
      status: TenantAccountStatus.DISABLED,
      mustChangePassword: false,
    });
    client.tenantAccount.update.mockResolvedValue({
      status: TenantAccountStatus.ACTIVE,
      mustChangePassword: false,
    });

    const result = await service.reactivateAccess('tenant-1');

    expect(result.status).toBe('ACTIVE');
    expect(result.temporaryPassword).toBeUndefined();
  });
});
