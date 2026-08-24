import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { BillType } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateLeaseDTO } from './dto/create-lease.dto';
import { LeasesService } from './leases.service';

describe('LeasesService', () => {
  const client = {
    unit: { findFirst: jest.fn() },
    tenant: { findFirst: jest.fn() },
    lease: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
  };
  // createLease runs inside runInTenantTransaction — hand the callback a tx
  // backed by the same mocks so the assertions below keep working.
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ ...client, $executeRaw: jest.fn() }),
    ),
  };

  const service = new LeasesService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    prisma as unknown as PrismaService,
  );

  const createBody: CreateLeaseDTO = {
    unitId: 'unit-1',
    tenantId: 'tenant-1',
    startDate: '2026-01-01',
    endDate: '2031-01-01',
    monthlyRent: 3900,
    dueDay: 5,
  };

  beforeEach(() => jest.clearAllMocks());

  describe('createLease', () => {
    it('rejects an inverted date range', async () => {
      await expect(
        service.createLease({ ...createBody, startDate: '2031-01-01', endDate: '2026-01-01' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throws NotFound when the unit does not exist', async () => {
      client.unit.findFirst.mockResolvedValue(null);
      client.tenant.findFirst.mockResolvedValue({ id: 'tenant-1' });

      await expect(service.createLease(createBody)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects overlapping leases on the same unit', async () => {
      client.unit.findFirst.mockResolvedValue({ id: 'unit-1' });
      client.tenant.findFirst.mockResolvedValue({ id: 'tenant-1' });
      client.lease.findFirst.mockResolvedValue({ id: 'existing-lease' });

      await expect(service.createLease(createBody)).rejects.toBeInstanceOf(ConflictException);
      expect(client.lease.create).not.toHaveBeenCalled();
    });
  });

  describe('getLease', () => {
    const detail = {
      id: 'lease-1',
      startDate: new Date('2026-01-01'),
      endDate: new Date('2026-12-31'),
      monthlyRent: 8000,
      dueDay: 5,
      terminatedAt: null,
      notes: null,
      unitId: 'unit-1',
      tenantId: 'tenant-1',
      createdAt: new Date(),
      updatedAt: new Date(),
      tenant: { id: 'tenant-1', firstName: 'Mina', lastName: 'Santos' },
      unit: { id: 'unit-1', unitNo: 'B2', property: { id: 'property-1', name: 'Sunset Residences' } },
      bills: [],
    };

    it('returns a validated rent charge snapshot', async () => {
      client.lease.findFirst.mockResolvedValue({
        ...detail,
        rentCharges: [
          { name: 'Monthly Rent', billType: BillType.RENT, amount: 6500 },
          { name: 'Parking', billType: BillType.OTHER, description: 'Slot B2', amount: 1500 },
        ],
      });

      const lease = await service.getLease('lease-1');

      expect(lease.rentCharges).toEqual([
        { name: 'Monthly Rent', billType: BillType.RENT, amount: 6500 },
        { name: 'Parking', billType: BillType.OTHER, description: 'Slot B2', amount: 1500 },
      ]);
    });

    it('degrades a malformed rent charge snapshot to null', async () => {
      client.lease.findFirst.mockResolvedValue({
        ...detail,
        rentCharges: [{ name: 'Monthly Rent', billType: BillType.RENT, amount: '6500' }],
      });

      await expect(service.getLease('lease-1')).resolves.toMatchObject({ rentCharges: null });
    });
  });

  describe('terminateLease', () => {
    const baseLease = {
      id: 'lease-1',
      startDate: new Date('2026-01-01'),
      endDate: new Date('2099-01-01'),
      terminatedAt: null,
      unitId: 'unit-1',
    };

    it('rejects a second termination', async () => {
      client.lease.findFirst.mockResolvedValue({ ...baseLease, terminatedAt: new Date() });

      await expect(service.terminateLease('lease-1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects terminating a lease that already ended', async () => {
      client.lease.findFirst.mockResolvedValue({ ...baseLease, endDate: new Date('2000-01-01') });

      await expect(service.terminateLease('lease-1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('still allows terminating a lease that ends today (@db.Date boundary)', async () => {
      const todayDateOnly = new Date(new Date().toISOString().slice(0, 10));
      client.lease.findFirst.mockResolvedValue({ ...baseLease, endDate: todayDateOnly });
      client.lease.update.mockResolvedValue({ ...baseLease, terminatedAt: new Date() });

      await expect(service.terminateLease('lease-1')).resolves.toBeDefined();
    });

    it('sets terminatedAt on an active lease', async () => {
      client.lease.findFirst.mockResolvedValue(baseLease);
      client.lease.update.mockResolvedValue({ ...baseLease, terminatedAt: new Date() });

      await service.terminateLease('lease-1');

      expect(client.lease.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'lease-1' }, data: { terminatedAt: expect.any(Date) as Date } }),
      );
    });
  });
});
