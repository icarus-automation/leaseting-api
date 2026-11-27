import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { PricingBasis, Prisma, PropertyMode } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { resolveMediaTarget, type VariantSpec } from '../../core/media/media-registry';
import { MediaVariantService } from '../../core/media/media-variant.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { FloorsService } from './floors.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

jest.mock('../../core/media/constrain-source-image', () => ({
  constrainSourceImage: jest.fn((file: Express.Multer.File) => Promise.resolve(file)),
}));

function specFor(key: string, variant: 'map' | 'thumb'): VariantSpec {
  const target = resolveMediaTarget(key, variant);
  if (target.kind !== 'variant') throw new Error(`${key} has no ${variant} variant`);
  return target.spec;
}

const flushPromises = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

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

  const variants = { ensureVariant: jest.fn() };

  const service = new FloorsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
    variants as unknown as MediaVariantService,
  );

  const uploadedKey = 'floor-plans/new-plan.jpg';
  const planImage = {
    buffer: Buffer.from('plan'),
    mimetype: 'image/jpeg',
    originalname: 'plan.jpg',
  } as Express.Multer.File;

  function expectPrebuiltVariants(key: string): void {
    expect(variants.ensureVariant).toHaveBeenCalledTimes(2);
    expect(variants.ensureVariant).toHaveBeenCalledWith(key, specFor(key, 'map'));
    expect(variants.ensureVariant).toHaveBeenCalledWith(key, specFor(key, 'thumb'));
  }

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

  beforeEach(() => {
    jest.clearAllMocks();
    variants.ensureVariant.mockResolvedValue(Buffer.from('variant'));
    storage.uploadObject.mockResolvedValue(uploadedKey);
  });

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
    beforeEach(() => client.property.findFirst.mockResolvedValue({ id: 'prop-1' }));

    it('throws NotFound when the property does not exist', async () => {
      client.property.findFirst.mockResolvedValue(null);

      await expect(service.createFloor('missing', { level: 1 }, undefined)).rejects.toBeInstanceOf(NotFoundException);
      expect(storage.uploadObject).not.toHaveBeenCalled();
    });

    it('prebuilds the map and thumb variants of the uploaded plan once the floor is saved', async () => {
      client.floor.create.mockResolvedValue({ ...baseFloor, planImageKey: uploadedKey });

      const floor = await service.createFloor('prop-1', { level: 1 }, planImage);

      expectPrebuiltVariants(uploadedKey);
      expect(floor.planImageUrl).toContain(`/media/${uploadedKey}?v=map`);
    });

    it('prebuilds nothing when the floor has no plan', async () => {
      client.floor.create.mockResolvedValue({ ...baseFloor, planImageKey: null });

      await service.createFloor('prop-1', { level: 1 }, undefined);

      expect(variants.ensureVariant).not.toHaveBeenCalled();
    });

    it('prebuilds nothing and removes the upload when the floor write fails', async () => {
      client.floor.create.mockRejectedValue(new Error('write failed'));

      await expect(service.createFloor('prop-1', { level: 1 }, planImage)).rejects.toThrow();
      expect(storage.deleteObject).toHaveBeenCalledWith(uploadedKey);
      expect(variants.ensureVariant).not.toHaveBeenCalled();
    });

    it('still resolves, and logs, when a variant build fails', async () => {
      client.floor.create.mockResolvedValue({ ...baseFloor, planImageKey: uploadedKey });
      variants.ensureVariant.mockRejectedValue(new Error('encode failed'));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await expect(service.createFloor('prop-1', { level: 1 }, planImage)).resolves.toMatchObject({ id: 'floor-1' });
      await flushPromises();

      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`floor floor-1 (${uploadedKey}): encode failed`));
      warn.mockRestore();
    });
  });

  describe('updateFloor', () => {
    beforeEach(() => client.floor.findFirst.mockResolvedValue(baseFloor));

    it('prebuilds the variants of a replacement plan', async () => {
      client.floor.update.mockResolvedValue({ ...baseFloor, planImageKey: uploadedKey });

      await service.updateFloor('floor-1', {}, planImage);

      expectPrebuiltVariants(uploadedKey);
      expect(storage.deleteObject).toHaveBeenCalledWith(baseFloor.planImageKey);
    });

    it('prebuilds nothing when no plan is uploaded', async () => {
      client.floor.update.mockResolvedValue({ ...baseFloor, name: 'Ground' });

      await service.updateFloor('floor-1', { name: 'Ground' }, undefined);

      expect(variants.ensureVariant).not.toHaveBeenCalled();
    });

    it('prebuilds nothing when the plan is removed', async () => {
      client.floor.update.mockResolvedValue({ ...baseFloor, planImageKey: null });

      await service.updateFloor('floor-1', { removePlanImage: true }, undefined);

      expect(variants.ensureVariant).not.toHaveBeenCalled();
      expect(storage.deleteObject).toHaveBeenCalledWith(baseFloor.planImageKey);
    });

    it('prebuilds nothing and removes the upload when the floor write fails', async () => {
      client.floor.update.mockRejectedValue(new Error('write failed'));

      await expect(service.updateFloor('floor-1', {}, planImage)).rejects.toThrow();
      expect(storage.deleteObject).toHaveBeenCalledWith(uploadedKey);
      expect(variants.ensureVariant).not.toHaveBeenCalled();
    });

    it('still resolves, and logs, when a variant build fails', async () => {
      client.floor.update.mockResolvedValue({ ...baseFloor, planImageKey: uploadedKey });
      variants.ensureVariant.mockRejectedValue(new Error('encode failed'));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await expect(service.updateFloor('floor-1', {}, planImage)).resolves.toMatchObject({ id: 'floor-1' });
      await flushPromises();

      expect(warn).toHaveBeenCalledTimes(2);
      warn.mockRestore();
    });
  });
});
