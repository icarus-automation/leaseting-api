import { ConflictException, NotFoundException } from '@nestjs/common';
import { PricingBasis, Prisma, PropertyMode } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { FloorsService } from './floors.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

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
    propertyScopeServiceFor(),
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
        property: { mode: 'RENTAL', defaultRatePerSqm: null },
        units: [
          {
            id: 'u1',
            unitNo: '101',
            monthlyRent: null,
            mapCoordinates: null,
            notes: null,
            ownerships: [],
            leases: [{ id: 'l1', resident: { firstName: 'Juan', lastName: 'Dela Cruz' }, bills: [] }],
          },
          {
            id: 'u2',
            unitNo: '102',
            monthlyRent: null,
            mapCoordinates: null,
            notes: null,
            ownerships: [],
            leases: [{ id: 'l2', resident: { firstName: 'Ana', lastName: 'Reyes' }, bills: [{ id: 'b1' }] }],
          },
          { id: 'u3', unitNo: '103', monthlyRent: null, mapCoordinates: null, notes: null, ownerships: [], leases: [] },
        ],
      });

      const floor = await service.getFloor('floor-1');

      expect(floor.planImageUrl).toBe('http://localhost:8000/api/v1/media/floor-plans/plan.png?v=map&r=1');
      expect(floor.planThumbUrl).toBe('http://localhost:8000/api/v1/media/floor-plans/plan.png?v=thumb&r=1');
      expect(floor.units[0]).toMatchObject({
        status: 'OCCUPIED',
        hasOverdueBills: false,
        activeLease: { id: 'l1', residentName: 'Juan Dela Cruz' },
      });
      expect(floor.units[1]).toMatchObject({ status: 'OCCUPIED', hasOverdueBills: true });
      expect(floor.units[2]).toMatchObject({ status: 'VACANT', activeLease: null, currentOwner: null });
      expect(floor.summary).toEqual({ total: 3, settled: 1, overdue: 1, vacant: 1 });
      expect(floor.units[2].computedMonthlyRent).toBeNull();
      expect(floor.units[2].pricingBasis).toBe(PricingBasis.FIXED);
    });

    it('paints a sold condo unit overdue from owner bills and ignores leases', async () => {
      client.floor.findFirst.mockResolvedValue({
        ...baseFloor,
        property: { mode: PropertyMode.CONDO, defaultRatePerSqm: null },
        units: [
          {
            id: 'u301',
            unitNo: '301',
            monthlyRent: null,
            mapCoordinates: null,
            notes: null,
            leases: [{ id: 'l1', resident: { firstName: 'Ignored', lastName: 'Lease' }, bills: [{ id: 'b1' }] }],
            ownerships: [
              {
                id: 'own-1',
                resident: { firstName: 'Elena', lastName: 'Cruz' },
                bills: [{ id: 'owner-overdue-1' }],
              },
            ],
          },
          {
            id: 'u304',
            unitNo: '304',
            monthlyRent: null,
            mapCoordinates: null,
            notes: null,
            leases: [],
            ownerships: [],
          },
        ],
      });

      const floor = await service.getFloor('floor-1');

      expect(floor.units[0]).toMatchObject({
        status: 'SOLD',
        hasOverdueBills: true,
        activeLease: null,
        currentOwner: { id: 'own-1', residentName: 'Elena Cruz' },
      });
      expect(floor.units[1]).toMatchObject({
        status: 'AVAILABLE',
        hasOverdueBills: false,
        activeLease: null,
        currentOwner: null,
      });
      expect(floor.summary).toEqual({ total: 2, settled: 0, overdue: 1, vacant: 1 });
    });

    it('copies the property rate onto a per-sqm floor unit', async () => {
      client.floor.findFirst.mockResolvedValue({
        ...baseFloor,
        property: { mode: 'RENTAL', defaultRatePerSqm: new Prisma.Decimal(650) },
        units: [
          {
            id: 'u108',
            unitNo: '108',
            monthlyRent: new Prisma.Decimal(5000),
            mapCoordinates: null,
            notes: null,
            pricingBasis: PricingBasis.PER_SQM,
            floorAreaSqm: new Prisma.Decimal('45.5'),
            ratePerSqmOverride: null,
            ownerships: [],
            leases: [],
          },
        ],
      });

      const floor = await service.getFloor('floor-1');

      expect(floor.units[0]).toMatchObject({
        monthlyRent: new Prisma.Decimal(5000),
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: 45.5,
        ratePerSqmOverride: null,
        effectiveRatePerSqm: 650,
        computedMonthlyRent: 29575,
        status: 'VACANT',
      });
    });

    it('emits null plan URLs together when the floor has no plan', async () => {
      client.floor.findFirst.mockResolvedValue({ ...baseFloor, planImageKey: null, units: [] });

      const floor = await service.getFloor('floor-1');

      expect(floor.planImageUrl).toBeNull();
      expect(floor.planThumbUrl).toBeNull();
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
