import { ConflictException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { AuditAction, PricingBasis, Prisma, PropertyMode } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { CreatePropertyDTO } from './dto/create-property.dto';
import { UpdatePropertyDTO } from './dto/update-property.dto';
import { PropertiesService } from './properties.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function imageFile(): Express.Multer.File {
  return {
    buffer: PIXEL_PNG,
    originalname: 'a.png',
    mimetype: 'image/png',
    size: PIXEL_PNG.length,
  } as Express.Multer.File;
}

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

  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ ...client, $executeRaw: jest.fn() })),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new PropertiesService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
    prisma as unknown as PrismaService,
    audit as never,
  );

  const baseProperty = {
    id: 'prop-1',
    name: 'Brickstone Boarding House',
    propertyTypeId: 'type-1',
    propertyType: { id: 'type-1', name: 'Boarding House' },
    addressLine: '624 Quezon Ave.',
    city: 'Quezon City',
    mode: PropertyMode.RENTAL,
    imageKey: null,
    defaultRatePerSqm: null,
    duesPricingBasis: PricingBasis.FIXED,
    duesAmount: null,
    duesRatePerSqm: null,
    duesDueDay: 1,
    billsElectricityByDefault: true,
    billsWaterByDefault: true,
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
            { id: 'u1', leases: [{ bills: [] }], ownerships: [] },
            { id: 'u2', leases: [{ bills: [{ id: 'b1' }] }], ownerships: [] },
            { id: 'u3', leases: [], ownerships: [] },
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
          { name: 'Dup', propertyTypeId: 'type-1', addressLine: 'A', city: 'B', mode: PropertyMode.RENTAL },
          imageFile(),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(storage.deleteObject).toHaveBeenCalledWith('properties/img.png');
    });

    it('emits a thumb media URL for the stored image key', async () => {
      storage.uploadObject.mockResolvedValue('properties/photo.png');
      client.property.create.mockResolvedValue({ ...baseProperty, imageKey: 'properties/photo.png' });

      const result = await service.createProperty(
        { name: 'Brickstone Boarding House', propertyTypeId: 'type-1', addressLine: 'A', city: 'B', mode: PropertyMode.RENTAL },
        imageFile(),
      );

      expect(result.imageUrl).toBe('http://localhost:8000/api/v1/media/properties/photo.png?v=thumb&r=1');
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'PROPERTY_CREATED',
          propertyId: 'prop-1',
        }),
      );
      expect((audit.record.mock.calls[0] as [unknown, { target: { type: string; label: string } }])[1].target).toMatchObject({
        type: 'PROPERTY',
        label: 'Brickstone Boarding House',
      });
    });

    it('rejects unknown or archived property types before uploading anything', async () => {
      client.propertyType.findFirst.mockResolvedValue(null);

      await expect(
        service.createProperty(
          { name: 'New', propertyTypeId: 'type-gone', addressLine: 'A', city: 'B', mode: PropertyMode.RENTAL },
          undefined,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(storage.uploadObject).not.toHaveBeenCalled();
      expect(client.property.create).not.toHaveBeenCalled();
    });
  });

  describe('defaultRatePerSqm', () => {
    it('stores a new default and returns it as a JSON number', async () => {
      client.property.create.mockImplementation(({ data }: { data: { defaultRatePerSqm: number } }) =>
        Promise.resolve({ ...baseProperty, defaultRatePerSqm: new Prisma.Decimal(data.defaultRatePerSqm) }),
      );

      const result = await service.createProperty(
        {
          name: 'Brickstone Boarding House',
          propertyTypeId: 'type-1',
          addressLine: 'A',
          city: 'B',
          mode: PropertyMode.RENTAL,
          defaultRatePerSqm: 200,
        },
        undefined,
      );

      expect(result.defaultRatePerSqm).toBe(200);
      expect(client.property.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ defaultRatePerSqm: 200 }) as unknown }),
      );
    });

    it('clears the default when the patch sends null', async () => {
      client.property.findFirst.mockResolvedValue({ ...baseProperty, defaultRatePerSqm: new Prisma.Decimal(200) });
      client.property.update.mockResolvedValue({ ...baseProperty, defaultRatePerSqm: null });

      const result = await service.updateProperty('prop-1', { defaultRatePerSqm: null }, undefined);

      expect(result.defaultRatePerSqm).toBeNull();
      expect(client.property.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ defaultRatePerSqm: null }) as unknown }),
      );
    });
  });

  describe('association dues settings', () => {
    it('stores and returns fixed condo dues and their due day', async () => {
      client.property.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({
          ...baseProperty,
          ...data,
          mode: PropertyMode.CONDO,
          duesPricingBasis: data['duesPricingBasis'] ?? PricingBasis.FIXED,
          duesAmount: new Prisma.Decimal(data['duesAmount'] as number),
          duesRatePerSqm: null,
          duesDueDay: data['duesDueDay'] ?? 1,
        }),
      );

      const result = await service.createProperty(
        {
          name: 'Mariposa',
          propertyTypeId: 'type-1',
          addressLine: '48 Mariposa Street',
          city: 'Makati',
          mode: PropertyMode.CONDO,
          duesPricingBasis: PricingBasis.FIXED,
          duesAmount: 2500,
          duesDueDay: 10,
        },
        undefined,
      );

      expect(result).toMatchObject({
        duesPricingBasis: PricingBasis.FIXED,
        duesAmount: 2500,
        duesRatePerSqm: null,
        duesDueDay: 10,
      });
      expect(client.property.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            duesPricingBasis: PricingBasis.FIXED,
            duesAmount: 2500,
            duesDueDay: 10,
          }) as unknown,
        }),
      );
    });

    it('accepts per-sqm dues fields from multipart text', async () => {
      const body = plainToInstance(CreatePropertyDTO, {
        name: 'Mariposa',
        propertyTypeId: '5f0c6a8e-2b1d-4c3e-9f7a-1d2e3f4a5b6c',
        addressLine: '48 Mariposa Street',
        city: 'Makati',
        mode: PropertyMode.CONDO,
        duesPricingBasis: PricingBasis.PER_SQM,
        duesRatePerSqm: '35.50',
        duesDueDay: '15',
      });

      expect(await validate(body)).toEqual([]);
      expect(body.duesRatePerSqm).toBe(35.5);
      expect(body.duesDueDay).toBe(15);
    });
  });

  describe('utility billing defaults', () => {
    const multipartBody = (fields: Record<string, string>) =>
      plainToInstance(CreatePropertyDTO, {
        name: 'Brickstone Boarding House',
        propertyTypeId: '5f0c6a8e-2b1d-4c3e-9f7a-1d2e3f4a5b6c',
        addressLine: '624 Quezon Ave.',
        city: 'Quezon City',
        ...fields,
        mode: PropertyMode.RENTAL,
      });

    it('reads the multipart text "true" and "false" as booleans, and refuses anything else', async () => {
      const body = multipartBody({ billsElectricityByDefault: 'false', billsWaterByDefault: 'true' });

      expect(await validate(body)).toEqual([]);
      expect(body.billsElectricityByDefault).toBe(false);
      expect(body.billsWaterByDefault).toBe(true);
      expect(await validate(multipartBody({ billsWaterByDefault: 'maybe' }))).toHaveLength(1);
    });

    it('creates the property with the chosen defaults and returns them', async () => {
      client.propertyType.findFirst.mockResolvedValue({ id: 'type-1' });
      // Like the database: a column left undefined takes its default (billed).
      client.property.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({
          ...baseProperty,
          defaultRatePerSqm: null,
          ...data,
          billsElectricityByDefault: data.billsElectricityByDefault ?? true,
          billsWaterByDefault: data.billsWaterByDefault ?? true,
        }),
      );

      const result = await service.createProperty(
        { name: 'Brickstone', propertyTypeId: 'type-1', addressLine: 'A', city: 'B', mode: PropertyMode.RENTAL, billsWaterByDefault: false },
        undefined,
      );

      expect(client.property.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ billsWaterByDefault: false }) as unknown }),
      );
      expect(result.billsElectricityByDefault).toBe(true);
      expect(result.billsWaterByDefault).toBe(false);
    });

    it("changes only the property's defaults, never its existing leases", async () => {
      client.property.findFirst.mockResolvedValue({ ...baseProperty, defaultRatePerSqm: null });
      client.property.update.mockResolvedValue({
        ...baseProperty,
        defaultRatePerSqm: null,
        billsElectricityByDefault: false,
        billsWaterByDefault: true,
      });

      const result = await service.updateProperty('prop-1', { billsElectricityByDefault: false }, undefined);

      expect(client.property.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ billsElectricityByDefault: false, billsWaterByDefault: undefined }) as unknown,
        }),
      );
      expect(client.lease.findFirst).not.toHaveBeenCalled();
      expect(result.billsElectricityByDefault).toBe(false);
    });
  });

  describe('mode', () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

    it('stores the mode chosen at create', async () => {
      client.property.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...baseProperty, defaultRatePerSqm: null, ...data }),
      );

      const result = await service.createProperty(
        {
          name: 'Mariposa',
          propertyTypeId: 'type-1',
          addressLine: 'A',
          city: 'B',
          mode: PropertyMode.CONDO,
        },
        undefined,
      );

      expect(client.property.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ mode: PropertyMode.CONDO }) as unknown }),
      );
      expect(result.mode).toBe(PropertyMode.CONDO);
    });

    it('rejects mode on update, and still accepts propertyTypeId', async () => {
      await expect(
        pipe.transform(
          { mode: PropertyMode.RENTAL, propertyTypeId: '5f0c6a8e-2b1d-4c3e-9f7a-1d2e3f4a5b6c' },
          { type: 'body', metatype: UpdatePropertyDTO },
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          { propertyTypeId: '5f0c6a8e-2b1d-4c3e-9f7a-1d2e3f4a5b6c' },
          { type: 'body', metatype: UpdatePropertyDTO },
        ),
      ).resolves.toEqual({ propertyTypeId: '5f0c6a8e-2b1d-4c3e-9f7a-1d2e3f4a5b6c' });

      client.property.findFirst.mockResolvedValue({ ...baseProperty, defaultRatePerSqm: null });
      client.propertyType.findFirst.mockResolvedValue({ id: 'type-2' });
      client.property.update.mockResolvedValue({
        ...baseProperty,
        propertyTypeId: 'type-2',
        propertyType: { id: 'type-2', name: 'Condo' },
        defaultRatePerSqm: null,
      });

      await service.updateProperty('prop-1', { propertyTypeId: 'type-2' }, undefined);

      expect(client.property.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ propertyTypeId: 'type-2' }) as unknown,
        }),
      );
      const update = (client.property.update.mock.calls as [[{ data: Record<string, unknown> }]])[0][0];
      expect(update.data).not.toHaveProperty('mode');
    });
  });

  describe('getProperty', () => {
    it('emits a photo thumb and floor map/thumb URLs that go null together', async () => {
      client.property.findFirst.mockResolvedValue({
        ...baseProperty,
        imageKey: 'properties/photo.png',
        floors: [
          { id: 'floor-1', level: 1, name: null, planImageKey: 'floor-plans/plan.png' },
          { id: 'floor-2', level: 2, name: 'Top', planImageKey: null },
        ],
      });

      const result = await service.getProperty('prop-1');

      expect(result.imageUrl).toBe('http://localhost:8000/api/v1/media/properties/photo.png?v=thumb&r=1');
      expect(result.floors[0]).toEqual({
        id: 'floor-1',
        level: 1,
        name: null,
        planImageUrl: 'http://localhost:8000/api/v1/media/floor-plans/plan.png?v=map&r=1',
        planThumbUrl: 'http://localhost:8000/api/v1/media/floor-plans/plan.png?v=thumb&r=1',
      });
      expect(result.floors[1]).toEqual({
        id: 'floor-2',
        level: 2,
        name: 'Top',
        planImageUrl: null,
        planThumbUrl: null,
      });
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

  describe('archived properties', () => {
    it('lists the archived ones on request, and current ones by default', async () => {
      client.property.findMany.mockResolvedValue([]);
      client.property.count.mockResolvedValue(0);

      await service.getAllProperties({ page: 1, limit: 10, scope: 'archived' });
      await service.getAllProperties({ page: 1, limit: 10 });

      const wheres = client.property.findMany.mock.calls.map(([args]: [{ where: unknown }]) => args.where);
      expect(wheres).toEqual([{ isArchived: true }, { isArchived: false }]);
    });

    it('restores an archived property and records who did it', async () => {
      client.property.findFirst.mockResolvedValue({ ...baseProperty, isArchived: true });
      client.property.update.mockResolvedValue(baseProperty);

      const restored = await service.restoreProperty('prop-1');

      expect(client.property.findFirst).toHaveBeenCalledWith({ where: { id: 'prop-1', isArchived: true } });
      expect(client.property.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'prop-1' }, data: { isArchived: false } }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: AuditAction.PROPERTY_RESTORED,
          before: { status: 'Archived' },
          after: { status: 'Active' },
        }),
      );
      expect(restored.name).toBe(baseProperty.name);
    });

    it('refuses a restore whose name a current property took meanwhile', async () => {
      client.property.findFirst.mockResolvedValue({ ...baseProperty, isArchived: true });
      client.property.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' }),
      );

      await expect(service.restoreProperty('prop-1')).rejects.toThrow('Property name already in use');
    });

    it('finds nothing to restore for a current property', async () => {
      client.property.findFirst.mockResolvedValue(null);

      await expect(service.restoreProperty('prop-1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
