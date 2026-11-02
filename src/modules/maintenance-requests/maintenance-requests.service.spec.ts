import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { MaintenanceRequestStatus, Prisma } from '@prisma/client';

import { isPrivateMediaKey } from '../../common/utils/private-object.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import {
  MAINTENANCE_REQUEST_PHOTO_PREFIX,
  MAX_MAINTENANCE_REQUEST_PHOTOS,
} from './maintenance-request.constants';
import { MaintenanceRequestsService } from './maintenance-requests.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('MaintenanceRequestsService', () => {
  const client = {
    lease: { findFirst: jest.fn() },
    unitOwnership: { findFirst: jest.fn() },
    maintenanceRequest: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const storage = { uploadObject: jest.fn(), deleteObject: jest.fn() };

  const service = new MaintenanceRequestsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
  );

  const photo = { originalname: 'leak.jpg', mimetype: 'image/jpeg', size: 12 } as Express.Multer.File;
  const body = { title: 'Leaking faucet', notes: 'Drips all night.' };

  const row = {
    id: 'req-1',
    title: 'Leaking faucet',
    notes: 'Drips all night.',
    status: MaintenanceRequestStatus.OPEN,
    photoKeys: ['maintenance-request-photos/a.jpg', 'maintenance-request-photos/b.jpg'],
    resolveNote: null,
    startedAt: null,
    resolvedAt: null,
    idempotencyKey: null,
    createdAt: new Date('2026-09-15T01:00:00Z'),
    updatedAt: new Date('2026-09-15T01:00:00Z'),
    organizationId: 'org-1',
    residentId: 'resident-1',
    leaseId: 'lease-1',
    ownershipId: null,
    unitId: 'unit-1',
    startedByUserId: null,
    resolvedByUserId: null,
    resident: { id: 'resident-1', firstName: 'Ace', lastName: 'Pasiliao' },
    unit: { id: 'unit-1', unitNo: '106', property: { id: 'prop-1', name: 'Brickstone' } },
    startedBy: null,
    resolvedBy: null,
  };

  function uniqueViolation(): Prisma.PrismaClientKnownRequestError {
    const error = Object.assign(new Error('unique'), { code: 'P2002' });
    Object.setPrototypeOf(error, Prisma.PrismaClientKnownRequestError.prototype);
    return error as Prisma.PrismaClientKnownRequestError;
  }

  beforeEach(() => jest.resetAllMocks());

  describe('createResidentMaintenanceRequest', () => {
    it('files against the lease in force, taking tenant, lease and unit from it', async () => {
      client.lease.findFirst.mockResolvedValue({ id: 'lease-1', unitId: 'unit-1' });
      storage.uploadObject
        .mockResolvedValueOnce('maintenance-request-photos/a.jpg')
        .mockResolvedValueOnce('maintenance-request-photos/b.jpg');
      client.maintenanceRequest.create.mockResolvedValue(row);

      const result = await service.createResidentMaintenanceRequest('resident-1', body, [photo, photo]);

      const [leaseQuery] = client.lease.findFirst.mock.calls[0] as [Prisma.LeaseFindFirstArgs];
      expect(leaseQuery.where).toMatchObject({ residentId: 'resident-1', terminatedAt: null });
      const [createArgs] = client.maintenanceRequest.create.mock.calls[0] as [Prisma.MaintenanceRequestCreateArgs];
      expect(createArgs.data).toMatchObject({
        organizationId: 'org-1',
        residentId: 'resident-1',
        leaseId: 'lease-1',
        ownershipId: null,
        unitId: 'unit-1',
        photoKeys: ['maintenance-request-photos/a.jpg', 'maintenance-request-photos/b.jpg'],
      });
      expect(client.unitOwnership.findFirst).not.toHaveBeenCalled();
      expect(result.leaseId).toBe('lease-1');
      expect(result.ownershipId).toBeNull();
      expect(storage.uploadObject).toHaveBeenCalledWith(photo, MAINTENANCE_REQUEST_PHOTO_PREFIX);
      expect(result.status).toBe(MaintenanceRequestStatus.OPEN);
      expect(result.photoUrls).toEqual([
        'http://localhost:8000/api/v1/portal/maintenance-requests/req-1/photos/0',
        'http://localhost:8000/api/v1/portal/maintenance-requests/req-1/photos/1',
      ]);
      expect(result).not.toHaveProperty('startedBy');
    });

    it('stores photos under a prefix the anonymous media proxy refuses', () => {
      expect(isPrivateMediaKey(`${MAINTENANCE_REQUEST_PHOTO_PREFIX}/a.jpg`)).toBe(true);
    });

    it('files a condo owner with no lease against their current ownership and its unit', async () => {
      client.lease.findFirst.mockResolvedValue(null);
      client.unitOwnership.findFirst.mockResolvedValue({ id: 'ownership-1', unitId: 'unit-3' });
      client.maintenanceRequest.create.mockResolvedValue({
        ...row,
        leaseId: null,
        ownershipId: 'ownership-1',
        unitId: 'unit-3',
        photoKeys: [],
      });

      const result = await service.createResidentMaintenanceRequest('resident-1', body, []);

      const [ownershipQuery] = client.unitOwnership.findFirst.mock.calls[0] as [Prisma.UnitOwnershipFindFirstArgs];
      expect(ownershipQuery.where).toMatchObject({ residentId: 'resident-1', endDate: null });
      const [createArgs] = client.maintenanceRequest.create.mock.calls[0] as [Prisma.MaintenanceRequestCreateArgs];
      expect(createArgs.data).toMatchObject({
        residentId: 'resident-1',
        leaseId: null,
        ownershipId: 'ownership-1',
        unitId: 'unit-3',
      });
      expect(result.leaseId).toBeNull();
      expect(result.ownershipId).toBe('ownership-1');
    });

    it('refuses a resident with neither a lease in force nor a current ownership before uploading anything', async () => {
      client.lease.findFirst.mockResolvedValue(null);
      client.unitOwnership.findFirst.mockResolvedValue(null);

      await expect(service.createResidentMaintenanceRequest('resident-1', body, [photo])).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(storage.uploadObject).not.toHaveBeenCalled();
    });

    it('refuses more photos than the cap', async () => {
      const photos = Array.from({ length: MAX_MAINTENANCE_REQUEST_PHOTOS + 1 }, () => photo);

      await expect(service.createResidentMaintenanceRequest('resident-1', body, photos)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(storage.uploadObject).not.toHaveBeenCalled();
    });

    it('deletes uploaded photos when the row cannot be written', async () => {
      client.lease.findFirst.mockResolvedValue({ id: 'lease-1', unitId: 'unit-1' });
      storage.uploadObject.mockResolvedValue('maintenance-request-photos/a.jpg');
      client.maintenanceRequest.create.mockRejectedValue(new Error('database down'));

      await expect(service.createResidentMaintenanceRequest('resident-1', body, [photo])).rejects.toThrow(
        'database down',
      );
      expect(storage.deleteObject).toHaveBeenCalledWith('maintenance-request-photos/a.jpg');
    });

    it('deletes the photos that landed when another upload fails, and writes no row', async () => {
      client.lease.findFirst.mockResolvedValue({ id: 'lease-1', unitId: 'unit-1' });
      storage.uploadObject
        .mockResolvedValueOnce('maintenance-request-photos/a.jpg')
        .mockRejectedValueOnce(new Error('Image upload failed'));

      await expect(service.createResidentMaintenanceRequest('resident-1', body, [photo, photo])).rejects.toThrow(
        'Image upload failed',
      );
      expect(storage.deleteObject).toHaveBeenCalledWith('maintenance-request-photos/a.jpg');
      expect(client.maintenanceRequest.create).not.toHaveBeenCalled();
    });

    it('returns the original request for a repeated idempotency key without uploading again', async () => {
      client.maintenanceRequest.findFirst.mockResolvedValue(row);

      const result = await service.createResidentMaintenanceRequest('resident-1', body, [photo], 'retry-1');

      expect(result.id).toBe('req-1');
      expect(client.maintenanceRequest.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { residentId: 'resident-1', idempotencyKey: 'retry-1' } }),
      );
      expect(storage.uploadObject).not.toHaveBeenCalled();
      expect(client.maintenanceRequest.create).not.toHaveBeenCalled();
    });

    it('hands back the winner when two sends with one key race, and drops its own photos', async () => {
      client.maintenanceRequest.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(row);
      client.lease.findFirst.mockResolvedValue({ id: 'lease-1', unitId: 'unit-1' });
      storage.uploadObject.mockResolvedValue('maintenance-request-photos/c.jpg');
      client.maintenanceRequest.create.mockRejectedValue(uniqueViolation());

      const result = await service.createResidentMaintenanceRequest('resident-1', body, [photo], 'retry-1');

      expect(result.id).toBe('req-1');
      expect(storage.deleteObject).toHaveBeenCalledWith('maintenance-request-photos/c.jpg');
    });
  });

  describe('tenant reads', () => {
    it('scopes the list to the signed-in tenant', async () => {
      client.maintenanceRequest.findMany.mockResolvedValue([row]);
      client.maintenanceRequest.count.mockResolvedValue(1);

      const result = await service.getResidentMaintenanceRequests('resident-1', {
        page: 1,
        limit: 10,
        status: MaintenanceRequestStatus.OPEN,
      });

      expect(client.maintenanceRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { residentId: 'resident-1', status: MaintenanceRequestStatus.OPEN } }),
      );
      expect(result.meta).toEqual({ total: 1, page: 1, limit: 10, lastPage: 1 });
    });

    it("reads another tenant's request as not found", async () => {
      client.maintenanceRequest.findFirst.mockResolvedValue(null);

      await expect(service.getResidentMaintenanceRequest('resident-2', 'req-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(client.maintenanceRequest.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'req-1', residentId: 'resident-2' } }),
      );
    });

    it('reports a photo index past the last photo as not found', async () => {
      client.maintenanceRequest.findFirst.mockResolvedValue({ photoKeys: ['maintenance-request-photos/a.jpg'] });

      await expect(service.getResidentMaintenanceRequestPhotoKey('resident-1', 'req-1', 1)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('staff queue', () => {
    it('filters by property through the unit and returns staff photo URLs', async () => {
      client.maintenanceRequest.findMany.mockResolvedValue([row]);
      client.maintenanceRequest.count.mockResolvedValue(1);

      const result = await service.getAllMaintenanceRequests({ page: 1, limit: 10, propertyId: 'prop-1' });

      expect(client.maintenanceRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { unit: { propertyId: 'prop-1' } } }),
      );
      expect(result.data[0].photoUrls[0]).toBe(
        'http://localhost:8000/api/v1/maintenance-requests/req-1/photos/0',
      );
      expect(result.data[0].startedBy).toBeNull();
    });
  });

  describe('transitions', () => {
    it('starts only an open request, recording who and when', async () => {
      client.maintenanceRequest.updateMany.mockResolvedValue({ count: 1 });
      client.maintenanceRequest.findFirst.mockResolvedValue({
        ...row,
        status: MaintenanceRequestStatus.IN_PROGRESS,
        startedAt: new Date(),
        startedBy: { id: 'staff-1', name: 'Ops Manager' },
      });

      const result = await service.startMaintenanceRequest('req-1', 'staff-1');

      const [update] = client.maintenanceRequest.updateMany.mock.calls[0] as [
        Prisma.MaintenanceRequestUpdateManyArgs,
      ];
      expect(update.where).toEqual({ id: 'req-1', status: MaintenanceRequestStatus.OPEN });
      expect(update.data).toMatchObject({
        status: MaintenanceRequestStatus.IN_PROGRESS,
        startedByUserId: 'staff-1',
      });
      expect(update.data.startedAt).toBeInstanceOf(Date);
      expect(result.status).toBe(MaintenanceRequestStatus.IN_PROGRESS);
      expect(result.startedBy).toEqual({ id: 'staff-1', name: 'Ops Manager' });
    });

    it.each([
      [MaintenanceRequestStatus.IN_PROGRESS, 'This request is already in progress.'],
      [MaintenanceRequestStatus.RESOLVED, 'This request is already resolved and cannot be restarted.'],
    ])('refuses to start a request that is %s', async (status, message) => {
      client.maintenanceRequest.updateMany.mockResolvedValue({ count: 0 });
      client.maintenanceRequest.findFirst.mockResolvedValue({ status });

      await expect(service.startMaintenanceRequest('req-1', 'staff-1')).rejects.toThrow(
        new ConflictException(message),
      );
    });

    it('resolves only an in-progress request and stores a blank note as none', async () => {
      client.maintenanceRequest.updateMany.mockResolvedValue({ count: 1 });
      client.maintenanceRequest.findFirst.mockResolvedValue({ ...row, status: MaintenanceRequestStatus.RESOLVED });

      await service.resolveMaintenanceRequest('req-1', '', 'staff-1');

      const [update] = client.maintenanceRequest.updateMany.mock.calls[0] as [
        Prisma.MaintenanceRequestUpdateManyArgs,
      ];
      expect(update.where).toEqual({ id: 'req-1', status: MaintenanceRequestStatus.IN_PROGRESS });
      expect(update.data).toMatchObject({
        status: MaintenanceRequestStatus.RESOLVED,
        resolvedByUserId: 'staff-1',
        resolveNote: null,
      });
      expect(update.data.resolvedAt).toBeInstanceOf(Date);
    });

    it.each([
      [MaintenanceRequestStatus.OPEN, 'Start this request before resolving it.'],
      [MaintenanceRequestStatus.RESOLVED, 'This request is already resolved.'],
    ])('refuses to resolve a request that is %s', async (status, message) => {
      client.maintenanceRequest.updateMany.mockResolvedValue({ count: 0 });
      client.maintenanceRequest.findFirst.mockResolvedValue({ status });

      await expect(service.resolveMaintenanceRequest('req-1', 'Fixed', 'staff-1')).rejects.toThrow(
        new ConflictException(message),
      );
    });

    it('reports a transition on a request outside the organization as not found', async () => {
      client.maintenanceRequest.updateMany.mockResolvedValue({ count: 0 });
      client.maintenanceRequest.findFirst.mockResolvedValue(null);

      await expect(service.startMaintenanceRequest('req-404', 'staff-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
