import { ConflictException, NotFoundException } from '@nestjs/common';

import { PARKING_ATTENDANT_ROLE } from '../../core/auth/organization-roles';
import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import {
  PARKING_ATTENDANT_DISABLED_REASON,
  ParkingAttendantsService,
} from './parking-attendants.service';

jest.mock('../../core/auth/provisioning', () => ({
  createCredentialUser: jest.fn(),
}));

jest.mock('better-auth/crypto', () => ({
  hashPassword: jest.fn().mockResolvedValue('hashed'),
}));

describe('ParkingAttendantsService', () => {
  // $executeRaw is the RLS `set_config` runInTenantTransaction runs first.
  const tx = { member: { create: jest.fn() }, $executeRaw: jest.fn() };

  const prisma = {
    member: { findMany: jest.fn(), findFirst: jest.fn() },
    user: { update: jest.fn() },
    account: { updateMany: jest.fn() },
    session: { deleteMany: jest.fn() },
    // Both shapes: the interactive form runInTenantTransaction uses, and the
    // batched array form the write paths use.
    $transaction: jest.fn((arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (client: typeof tx) => Promise<unknown>)(tx)
        : Promise.all(arg as Promise<unknown>[]),
    ),
  };

  const service = new ParkingAttendantsService(prisma as unknown as PrismaService, {
    organizationId: 'org-1',
  } as unknown as TenantPrismaService);

  const attendant = (overrides: Record<string, unknown> = {}) => ({
    id: 'user-1',
    name: 'Juan Guard',
    email: 'juan.guard@leaseting.com',
    banned: false,
    createdAt: new Date('2026-01-01'),
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (createCredentialUser as jest.Mock).mockResolvedValue(attendant());
  });

  it('lists the attendants of the active organization only', async () => {
    prisma.member.findMany.mockResolvedValue([{ user: attendant({ banned: true }) }]);

    const result = await service.getAllParkingAttendants();

    expect(prisma.member.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'org-1', role: PARKING_ATTENDANT_ROLE },
      }),
    );
    expect(result[0].status).toBe('DISABLED');
  });

  it('grants the parking role with the password the admin chose', async () => {
    const result = await service.createParkingAttendant({
      name: '  Juan Guard  ',
      email: ' Juan.Guard@Leaseting.com ',
      password: 'gate-4-north',
    });

    expect(createCredentialUser).toHaveBeenCalledWith(tx, {
      name: 'Juan Guard',
      email: 'juan.guard@leaseting.com',
      password: 'gate-4-north',
    });
    expect(tx.member.create).toHaveBeenCalledWith({
      data: { organizationId: 'org-1', userId: 'user-1', role: PARKING_ATTENDANT_ROLE },
    });
    expect(result.status).toBe('ACTIVE');
  });

  it('never answers with the password it was given', async () => {
    const result = await service.createParkingAttendant({
      name: 'Juan Guard',
      email: 'juan.guard@leaseting.com',
      password: 'gate-4-north',
    });

    expect(result).not.toHaveProperty('password');
  });

  it('signs every handheld out when the password changes', async () => {
    prisma.member.findFirst.mockResolvedValue({ user: attendant() });

    await service.setPassword('user-1', { password: 'gate-4-south' });

    expect(prisma.account.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1', providerId: 'credential' } }),
    );
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
  });

  it('bans and signs out an attendant it disables', async () => {
    prisma.member.findFirst.mockResolvedValue({ user: attendant() });
    prisma.user.update.mockResolvedValue(attendant({ banned: true }));

    const result = await service.disableParkingAttendant('user-1');

    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1' },
        data: { banned: true, banReason: PARKING_ATTENDANT_DISABLED_REASON },
      }),
    );
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
    expect(result.status).toBe('DISABLED');
  });

  it('refuses to enable an attendant who is not disabled', async () => {
    prisma.member.findFirst.mockResolvedValue({ user: attendant() });

    await expect(service.enableParkingAttendant('user-1')).rejects.toThrow(ConflictException);
  });

  it('hides an attendant belonging to another organization', async () => {
    prisma.member.findFirst.mockResolvedValue(null);

    await expect(service.setPassword('user-9', { password: 'gate-4-south' })).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.member.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-9', organizationId: 'org-1', role: PARKING_ATTENDANT_ROLE },
      }),
    );
  });
});
