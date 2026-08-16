import { ConflictException, NotFoundException } from '@nestjs/common';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { FloorsService } from './floors.service';

describe('FloorsService', () => {
  const client = {
    property: { findFirst: jest.fn() },
    floor: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn(), delete: jest.fn() },
  };
  const storage = {
    uploadObject: jest.fn(),
    deleteObject: jest.fn(),
    publicUrl: jest.fn((key: string | null) => (key ? `https://cdn.test/${key}` : null)),
  };

  const service = new FloorsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
  );

  const baseFloor = {
    id: 'floor-1',
    level: 1,
    name: null,
    planImageKey: 'floor-plans/plan.png',
    propertyId: 'prop-1',
    organizationId: 'org-1',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => jest.clearAllMocks());

  describe('getFloor', () => {
    it('derives per-unit display state and the legend summary', async () => {
      client.floor.findFirst.mockResolvedValue({
        ...baseFloor,
        units: [
          {
            id: 'u1',
            unitNo: '101',
            monthlyRent: null,
            mapCoordinates: null,
            notes: null,
            leases: [{ id: 'l1', tenant: { firstName: 'Juan', lastName: 'Dela Cruz' }, bills: [] }],
          },
          {
            id: 'u2',
            unitNo: '102',
            monthlyRent: null,
            mapCoordinates: null,
            notes: null,
            leases: [{ id: 'l2', tenant: { firstName: 'Ana', lastName: 'Reyes' }, bills: [{ id: 'b1' }] }],
          },
          { id: 'u3', unitNo: '103', monthlyRent: null, mapCoordinates: null, notes: null, leases: [] },
        ],
      });

      const floor = await service.getFloor('floor-1');

      expect(floor.planImageUrl).toBe('https://cdn.test/floor-plans/plan.png');
      expect(floor.units[0]).toMatchObject({
        status: 'OCCUPIED',
        hasOverdueBills: false,
        activeLease: { id: 'l1', tenantName: 'Juan Dela Cruz' },
      });
      expect(floor.units[1]).toMatchObject({ status: 'OCCUPIED', hasOverdueBills: true });
      expect(floor.units[2]).toMatchObject({ status: 'VACANT', activeLease: null });
      expect(floor.summary).toEqual({ total: 3, settled: 1, overdue: 1, vacant: 1 });
    });

    it('throws NotFound for unknown floors', async () => {
      client.floor.findFirst.mockResolvedValue(null);

      await expect(service.getFloor('missing')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('deleteFloor', () => {
    it('rejects when the floor still has units', async () => {
      client.floor.findFirst.mockResolvedValue({ ...baseFloor, _count: { units: 3 } });

      await expect(service.deleteFloor('floor-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.floor.delete).not.toHaveBeenCalled();
    });
  });

  describe('createFloor', () => {
    it('throws NotFound when the property does not exist', async () => {
      client.property.findFirst.mockResolvedValue(null);

      await expect(service.createFloor('missing', { level: 1 }, undefined)).rejects.toBeInstanceOf(NotFoundException);
      expect(storage.uploadObject).not.toHaveBeenCalled();
    });
  });
});
