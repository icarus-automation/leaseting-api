import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { PARKING_ATTENDANT_ROLE } from '../../core/auth/organization-roles';
import { limitedTo, propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { SetParkingAttendantPermissionsDTO } from './dto/set-parking-attendant-permissions.dto';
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
  const brickstone = { id: 'property-a', organizationId: 'org-1', name: 'Brickstone', isArchived: false };
  const tx = {
    member: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    property: {
      findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve([brickstone].filter((property) => where.id.in.includes(property.id))),
      ),
    },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const actor = { id: 'user-admin', name: 'Adam Admin', email: 'adam@example.com' };

  const prisma = {
    member: { findMany: jest.fn(), findFirst: jest.fn() },
    user: { update: jest.fn() },
    account: { updateMany: jest.fn() },
    session: { deleteMany: jest.fn() },
    $transaction: jest.fn((arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (client: typeof tx) => Promise<unknown>)(tx)
        : Promise.all(arg as Promise<unknown>[]),
    ),
  };

  const auditEvents = { record: jest.fn() };
  const service = new ParkingAttendantsService(
    prisma as unknown as PrismaService,
    { organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
    auditEvents as never,
  );

  const attendant = (overrides: Record<string, unknown> = {}) => ({
    id: 'user-1',
    name: 'Juan Guard',
    email: 'juan.guard@leaseting.com',
    banned: false,
    createdAt: new Date('2026-01-01'),
    ...overrides,
  });

  /** The membership row the service reads: its id, property limits, and user. */
  const membership = (user = attendant()) => ({ id: 'member-1', propertyIds: [], grantedPermissions: [], user });

  beforeEach(() => {
    jest.clearAllMocks();
    (createCredentialUser as jest.Mock).mockResolvedValue(attendant());
    tx.member.create.mockResolvedValue(membership());
  });

  it('lists the attendants of the active organization only', async () => {
    prisma.member.findMany.mockResolvedValue([membership(attendant({ banned: true }))]);

    const result = await service.getAllParkingAttendants();

    expect(prisma.member.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'org-1', role: PARKING_ATTENDANT_ROLE },
      }),
    );
    expect(result[0].status).toBe('DISABLED');
  });

  it('grants the parking role with the password the admin chose', async () => {
    const result = await service.createParkingAttendant(actor, {
      name: '  Juan Guard  ',
      email: ' Juan.Guard@Leaseting.com ',
      password: 'gate-4-north',
    });

    expect(createCredentialUser).toHaveBeenCalledWith(tx, {
      name: 'Juan Guard',
      email: 'juan.guard@leaseting.com',
      password: 'gate-4-north',
    });
    expect(tx.member.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { organizationId: 'org-1', userId: 'user-1', role: PARKING_ATTENDANT_ROLE, propertyIds: [] },
      }),
    );
    expect(result.status).toBe('ACTIVE');
    expect(result.propertyAccess).toEqual({ isLimited: false, propertyIds: [], properties: [] });
    // Every property is the default, so there is no limit change to audit.
    expect(auditEvents.record).not.toHaveBeenCalled();
  });

  it('never answers with the password it was given', async () => {
    const result = await service.createParkingAttendant(actor, {
      name: 'Juan Guard',
      email: 'juan.guard@leaseting.com',
      password: 'gate-4-north',
    });

    expect(result).not.toHaveProperty('password');
  });

  it('signs every handheld out when the password changes', async () => {
    prisma.member.findFirst.mockResolvedValue(membership());

    await service.setPassword('user-1', { password: 'gate-4-south' });

    expect(prisma.account.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1', providerId: 'credential' } }),
    );
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } });
  });

  it('bans and signs out an attendant it disables', async () => {
    prisma.member.findFirst.mockResolvedValue(membership());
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
    prisma.member.findFirst.mockResolvedValue(membership());

    await expect(service.enableParkingAttendant('user-1')).rejects.toThrow(ConflictException);
  });

  describe('property access', () => {
    it('limits an attendant to some properties and records the change', async () => {
      tx.member.findFirst.mockResolvedValue(membership());

      const result = await service.setAttendantPropertyAccess(actor, 'user-1', { propertyIds: ['property-a'] });

      expect(tx.member.update).toHaveBeenCalledWith({ where: { id: 'member-1' }, data: { propertyIds: ['property-a'] } });
      expect(result.propertyAccess).toEqual({ isLimited: true, propertyIds: ['property-a'], properties: [brickstone] });
      expect(auditEvents.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'MEMBER_PROPERTY_ACCESS_CHANGED',
          actor,
          target: { type: 'MEMBER', id: 'member-1', label: 'Juan Guard <juan.guard@leaseting.com>' },
          before: { propertyIds: [], propertyNames: [] },
          after: { propertyIds: ['property-a'], propertyNames: ['Brickstone'] },
        }),
      );
    });

    it('writes nothing when the limits do not change', async () => {
      tx.member.findFirst.mockResolvedValue({ ...membership(), propertyIds: ['property-a'] });

      await service.setAttendantPropertyAccess(actor, 'user-1', { propertyIds: ['property-a'] });

      expect(tx.member.update).not.toHaveBeenCalled();
      expect(auditEvents.record).not.toHaveBeenCalled();
    });

    it('creates an attendant already limited, and audits it', async () => {
      tx.member.create.mockResolvedValue({ ...membership(), propertyIds: ['property-a'] });

      const result = await service.createParkingAttendant(actor, {
        name: 'Juan Guard',
        email: 'juan.guard@leaseting.com',
        password: 'gate-4-north',
        propertyIds: ['property-a'],
      });

      expect(tx.member.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ propertyIds: ['property-a'] }) as object }),
      );
      expect(result.propertyAccess.propertyIds).toEqual(['property-a']);
      expect(auditEvents.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ action: 'MEMBER_PROPERTY_ACCESS_CHANGED', after: expect.objectContaining({ propertyIds: ['property-a'] }) as object }),
      );
    });

    it('answers 404 for someone who is not an attendant here', async () => {
      tx.member.findFirst.mockResolvedValue(null);

      await expect(service.setAttendantPropertyAccess(actor, 'user-9', { propertyIds: [] })).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('permissions', () => {
    const administer = ['parking_passes:administer'];

    it('gives an attendant a permission and records the change', async () => {
      tx.member.findFirst.mockResolvedValue(membership());

      const result = await service.setAttendantPermissions(actor, 'user-1', { permissions: administer });

      expect(tx.member.update).toHaveBeenCalledWith({
        where: { id: 'member-1' },
        data: { grantedPermissions: administer },
      });
      expect(result.grantedPermissions).toEqual(administer);
      expect(auditEvents.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'MEMBER_PERMISSIONS_CHANGED',
          actor,
          before: { permissions: [] },
          after: { permissions: administer },
        }),
      );
    });

    it('takes it back, and writes nothing when nothing changes', async () => {
      tx.member.findFirst.mockResolvedValue({ ...membership(), grantedPermissions: administer });

      await service.setAttendantPermissions(actor, 'user-1', { permissions: administer });
      expect(tx.member.update).not.toHaveBeenCalled();
      expect(auditEvents.record).not.toHaveBeenCalled();

      const result = await service.setAttendantPermissions(actor, 'user-1', { permissions: [] });
      expect(tx.member.update).toHaveBeenCalledWith({ where: { id: 'member-1' }, data: { grantedPermissions: [] } });
      expect(result.grantedPermissions).toEqual([]);
    });

    it('refuses someone who does not cover every property the attendant works', async () => {
      const limited = new ParkingAttendantsService(
        prisma as unknown as PrismaService,
        { organizationId: 'org-1' } as unknown as TenantPrismaService,
        propertyScopeServiceFor(limitedTo('property-a')),
        auditEvents as never,
      );
      tx.member.findFirst.mockResolvedValue(membership());

      await expect(
        limited.setAttendantPermissions(actor, 'user-1', { permissions: administer }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.member.update).not.toHaveBeenCalled();
    });

    it('answers 404 for someone who is not an attendant here', async () => {
      tx.member.findFirst.mockResolvedValue(null);

      await expect(
        service.setAttendantPermissions(actor, 'user-9', { permissions: administer }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('accepts only a permission an attendant may hold', async () => {
      const errorsFor = (permissions: unknown) =>
        validate(plainToInstance(SetParkingAttendantPermissionsDTO, { permissions }));

      await expect(errorsFor(administer)).resolves.toEqual([]);
      await expect(errorsFor([])).resolves.toEqual([]);
      await expect(errorsFor(['payments:void'])).resolves.toHaveLength(1);
      await expect(errorsFor('parking_passes:administer')).resolves.toHaveLength(1);
    });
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
