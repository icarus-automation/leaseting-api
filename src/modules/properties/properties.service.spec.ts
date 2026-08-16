import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { PropertiesService } from './properties.service';

describe('PropertiesService', () => {
  const client = {
    property: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    propertyType: { findFirst: jest.fn() },
    lease: { findFirst: jest.fn() },
  };
  const storage = {
    uploadObject: jest.fn(),
    deleteObject: jest.fn(),
    publicUrl: jest.fn((key: string | null) => (key ? `https://cdn.test/${key}` : null)),
  };

  const service = new PropertiesService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
  );

  const baseProperty = {
    id: 'prop-1',
    name: 'Brickstone Boarding House',
    propertyTypeId: 'type-1',
    propertyType: { id: 'type-1', name: 'Boarding House' },
    addressLine: '624 Quezon Ave.',
    city: 'Quezon City',
    imageKey: null,
    isArchived: false,
    organizationId: 'org-1',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    client.propertyType.findFirst.mockResolvedValue({ id: 'type-1' });
  });

  describe('getAllProperties', () => {
    it('derives unit summary counts from active leases and overdue bills', async () => {
      client.property.findMany.mockResolvedValue([
        {
          ...baseProperty,
          units: [
            { id: 'u1', leases: [{ bills: [] }] }, // occupied, settled
            { id: 'u2', leases: [{ bills: [{ id: 'b1' }] }] }, // occupied, overdue
            { id: 'u3', leases: [] }, // vacant
          ],
        },
      ]);
      client.property.count.mockResolvedValue(1);

      const result = await service.getAllProperties({ page: 1, limit: 10 });

      expect(result.data[0].unitSummary).toEqual({ total: 3, settled: 1, overdue: 1, vacant: 1 });
      expect(result.meta).toEqual({ total: 1, page: 1, limit: 10, lastPage: 1 });
    });
  });

  describe('createProperty', () => {
    it('maps unique violations to ConflictException and cleans up the uploaded image', async () => {
      storage.uploadObject.mockResolvedValue('properties/img.png');
      client.property.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' }),
      );

      await expect(
        service.createProperty(
          { name: 'Dup', propertyTypeId: 'type-1', addressLine: 'A', city: 'B' },
          { buffer: Buffer.from(''), originalname: 'a.png', mimetype: 'image/png' } as Express.Multer.File,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(storage.deleteObject).toHaveBeenCalledWith('properties/img.png');
    });

    it('rejects unknown or archived property types before uploading anything', async () => {
      client.propertyType.findFirst.mockResolvedValue(null);

      await expect(
        service.createProperty(
          { name: 'New', propertyTypeId: 'type-gone', addressLine: 'A', city: 'B' },
          undefined,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(storage.uploadObject).not.toHaveBeenCalled();
      expect(client.property.create).not.toHaveBeenCalled();
    });
  });

  describe('archiveProperty', () => {
    it('rejects when the property still has an active lease', async () => {
      client.property.findFirst.mockResolvedValue(baseProperty);
      client.lease.findFirst.mockResolvedValue({ id: 'lease-1' });

      await expect(service.archiveProperty('prop-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.property.update).not.toHaveBeenCalled();
    });

    it('throws NotFound for unknown or archived properties', async () => {
      client.property.findFirst.mockResolvedValue(null);

      await expect(service.archiveProperty('missing')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
