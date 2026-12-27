import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AuditAction, MaintenanceRequestStatus, Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { isPrivateMediaKey } from '../../common/utils/private-object.util';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { AuditEventsService } from '../audit-events/audit-events.service';
import { CancelMaintenanceRequestDTO } from './dto/cancel-maintenance-request.dto';
import { ReopenMaintenanceRequestDTO } from './dto/reopen-maintenance-request.dto';
import {
  MAINTENANCE_REQUEST_PHOTO_PREFIX,
  MAX_CANCEL_REASON_LENGTH,
  MAX_MAINTENANCE_REQUEST_PHOTOS,
  MAX_REOPEN_NOTE_LENGTH,
} from './maintenance-request.constants';
import { MaintenanceRequestsService } from './maintenance-requests.service';
import { limitedTo, propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('MaintenanceRequestsService', () => {
  const client = {
    lease: { findFirst: jest.fn() },
    unitOwnership: { findFirst: jest.fn() },
    maintenanceRequest: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
  };
  /** The transaction a status change runs in. */
  const tx = {
    $executeRaw: jest.fn(),
    maintenanceRequest: { findFirst: jest.fn(), update: jest.fn() },
    maintenanceRequestRound: { create: jest.fn() },
  };
  const prisma = { $transaction: jest.fn() };
  const storage = { uploadObject: jest.fn(), deleteObject: jest.fn() };
  const audit = { record: jest.fn() };

  function serviceFor(propertyScope = propertyScopeServiceFor()): MaintenanceRequestsService {
    return new MaintenanceRequestsService(
      prisma as unknown as PrismaService,
      { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
      storage as unknown as R2StorageService,
      propertyScope,
      audit as unknown as AuditEventsService,
    );
  }
  const service = serviceFor();

  const staff = { id: 'staff-1', name: 'Ops Manager', email: 'ops@brickstone.test' };
  const residentActor = { id: 'resident-user', name: 'Ace Pasiliao', email: 'ace@tenant.test' };

  const photo = { originalname: 'leak.jpg', mimetype: 'image/jpeg', size: 12 } as Express.Multer.File;
  const body = { title: 'Leaking faucet', notes: 'Drips all night.' };

  const row = {
    id: 'req-1',
    title: 'Leaking faucet',
    notes: 'Drips all night.',
    status: MaintenanceRequestStatus.OPEN,
    photoKeys: ['maintenance-request-photos/a.jpg', 'maintenance-request-photos/b.jpg'],
    resolveNote: null as string | null,
    startedAt: null as Date | null,
    resolvedAt: null as Date | null,
    resolutionPhotoKeys: [] as string[],
    cancelledAt: null as Date | null,
    cancelReason: null as string | null,
    cancelledByResident: false,
    reopenedAt: null as Date | null,
    reopenNote: null as string | null,
    reopenPhotoKeys: [] as string[],
    reopenedByResident: false,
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
    startedBy: null as { id: string; name: string } | null,
    resolvedBy: null as { id: string; name: string } | null,
    cancelledBy: null as { id: string; name: string } | null,
    reopenedBy: null as { id: string; name: string } | null,
    rounds: [] as Record<string, unknown>[],
    comments: [] as Record<string, unknown>[],
  };

  const startedAt = new Date('2026-09-15T02:00:00Z');
  const resolvedAt = new Date('2026-09-15T03:00:00Z');
  const resolvedRow = {
    ...row,
    status: MaintenanceRequestStatus.RESOLVED,
    startedAt,
    startedByUserId: 'staff-1',
    resolvedAt,
    resolvedByUserId: 'staff-1',
    resolveNote: 'Cleared the trap.',
    resolutionPhotoKeys: ['maintenance-request-photos/fix.jpg'],
  };

  /** The request as the locked read finds it, then as it reads back afterwards. */
  function given(current: { status: MaintenanceRequestStatus }, after: object = current): void {
    tx.maintenanceRequest.findFirst.mockResolvedValue({ ...row, ...current, unit: { propertyId: 'prop-1' } });
    client.maintenanceRequest.findFirst.mockResolvedValue({ ...row, ...after });
  }

  function writtenChange(): Prisma.MaintenanceRequestUpdateArgs {
    expect(tx.maintenanceRequest.update).toHaveBeenCalledTimes(1);
    const [args] = tx.maintenanceRequest.update.mock.calls[0] as [Prisma.MaintenanceRequestUpdateArgs];
    return args;
  }

  function auditEntry(): unknown {
    expect(audit.record).toHaveBeenCalledTimes(1);
    const [usedTx, entry] = audit.record.mock.calls[0] as [unknown, unknown];
    expect(usedTx).toBe(tx);
    return entry;
  }

  function expectNothingChanged(): void {
    expect(tx.maintenanceRequest.update).not.toHaveBeenCalled();
    expect(tx.maintenanceRequestRound.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  }

  function uniqueViolation(): Prisma.PrismaClientKnownRequestError {
    const error = Object.assign(new Error('unique'), { code: 'P2002' });
    Object.setPrototypeOf(error, Prisma.PrismaClientKnownRequestError.prototype);
    return error as Prisma.PrismaClientKnownRequestError;
  }

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation((run: (client: typeof tx) => Promise<unknown>) => run(tx));
  });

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

  describe('staff queue search', () => {
    beforeEach(() => {
      client.maintenanceRequest.findMany.mockResolvedValue([]);
      client.maintenanceRequest.count.mockResolvedValue(0);
    });

    it('searches title, notes, tenant and unit beside the property filter, within Manila days', async () => {
      await service.getAllMaintenanceRequests({
        page: 1,
        limit: 10,
        propertyId: 'prop-1',
        q: 'leak',
        createdFrom: '2026-11-01',
        createdTo: '2026-11-30',
      });

      expect(client.maintenanceRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            unit: { propertyId: 'prop-1' },
            createdAt: { gte: new Date('2026-10-31T16:00:00.000Z'), lt: new Date('2026-11-30T16:00:00.000Z') },
            AND: [
              {
                AND: [
                  {
                    OR: [
                      { title: { contains: 'leak', mode: 'insensitive' } },
                      { notes: { contains: 'leak', mode: 'insensitive' } },
                      {
                        resident: {
                          OR: [
                            { firstName: { contains: 'leak', mode: 'insensitive' } },
                            { lastName: { contains: 'leak', mode: 'insensitive' } },
                          ],
                        },
                      },
                      { unit: { unitNo: { contains: 'leak', mode: 'insensitive' } } },
                    ],
                  },
                ],
              },
            ],
          },
        }),
      );
    });

    it('refuses a reversed filing window', async () => {
      await expect(
        service.getAllMaintenanceRequests({ page: 1, limit: 10, createdFrom: '2026-11-30', createdTo: '2026-11-01' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('start', () => {
    it('starts an open request, recording who, when, and the audit entry', async () => {
      given(row, { status: MaintenanceRequestStatus.IN_PROGRESS, startedAt, startedBy: { id: 'staff-1', name: 'Ops Manager' } });

      const result = await service.startMaintenanceRequest('req-1', staff);

      const change = writtenChange();
      expect(change.data).toMatchObject({ status: MaintenanceRequestStatus.IN_PROGRESS, startedByUserId: 'staff-1' });
      expect(change.data.startedAt).toBeInstanceOf(Date);
      expect(result.startedBy).toEqual({ id: 'staff-1', name: 'Ops Manager' });
      expect(auditEntry()).toEqual({
        organizationId: 'org-1',
        action: AuditAction.MAINTENANCE_REQUEST_STARTED,
        actor: staff,
        target: { type: 'MAINTENANCE_REQUEST', id: 'req-1', label: 'Leaking faucet' },
        propertyId: 'prop-1',
        before: { status: 'Open' },
        after: { status: 'In progress' },
      });
    });

    it('locks the row before reading its status', async () => {
      given(row);

      await service.startMaintenanceRequest('req-1', staff);

      const lastLock = Math.max(...tx.$executeRaw.mock.invocationCallOrder);
      expect(lastLock).toBeLessThan(tx.maintenanceRequest.findFirst.mock.invocationCallOrder[0]);
      const statements = tx.$executeRaw.mock.calls.map(([parts]) => (parts as string[]).join('?'));
      expect(statements.some((sql) => sql.includes('FOR UPDATE'))).toBe(true);
    });

    it.each([
      [MaintenanceRequestStatus.IN_PROGRESS, 'This request is already in progress.'],
      [MaintenanceRequestStatus.RESOLVED, 'This request is already resolved. Reopen it before starting it again.'],
      [MaintenanceRequestStatus.CANCELLED, 'This request was cancelled.'],
    ])('refuses to start a request that is %s', async (status, message) => {
      given({ status });

      await expect(service.startMaintenanceRequest('req-1', staff)).rejects.toThrow(new ConflictException(message));
      expectNothingChanged();
    });

    it('reports a request outside the organization as not found', async () => {
      tx.maintenanceRequest.findFirst.mockResolvedValue(null);

      await expect(service.startMaintenanceRequest('req-404', staff)).rejects.toBeInstanceOf(NotFoundException);
      expectNothingChanged();
    });
  });

  describe('resolve', () => {
    const inProgress = { ...row, status: MaintenanceRequestStatus.IN_PROGRESS, startedAt };

    it('resolves without proof photos, storing a blank note as none', async () => {
      given(inProgress, resolvedRow);

      await service.resolveMaintenanceRequest('req-1', '', [], staff);

      expect(storage.uploadObject).not.toHaveBeenCalled();
      const change = writtenChange();
      expect(change.data).toMatchObject({
        status: MaintenanceRequestStatus.RESOLVED,
        resolvedByUserId: 'staff-1',
        resolveNote: null,
        resolutionPhotoKeys: [],
      });
      expect(change.data.resolvedAt).toBeInstanceOf(Date);
      expect(auditEntry()).toMatchObject({
        action: AuditAction.MAINTENANCE_REQUEST_RESOLVED,
        before: { status: 'In progress' },
        after: { status: 'Resolved' },
      });
    });

    it('stores completion proof beside the problem photos and returns its URLs', async () => {
      given(inProgress, {
        ...resolvedRow,
        resolutionPhotoKeys: ['maintenance-request-photos/x.jpg', 'maintenance-request-photos/y.jpg'],
      });
      client.maintenanceRequest.findFirst.mockResolvedValueOnce({ status: MaintenanceRequestStatus.IN_PROGRESS });
      storage.uploadObject
        .mockResolvedValueOnce('maintenance-request-photos/x.jpg')
        .mockResolvedValueOnce('maintenance-request-photos/y.jpg');

      const result = await service.resolveMaintenanceRequest('req-1', 'Replaced the washer.', [photo, photo], staff);

      expect(storage.uploadObject).toHaveBeenCalledWith(photo, MAINTENANCE_REQUEST_PHOTO_PREFIX);
      expect(writtenChange().data).toMatchObject({
        resolutionPhotoKeys: ['maintenance-request-photos/x.jpg', 'maintenance-request-photos/y.jpg'],
      });
      expect(writtenChange().data).not.toHaveProperty('photoKeys');
      expect(result.resolutionPhotoUrls).toEqual([
        'http://localhost:8000/api/v1/maintenance-requests/req-1/attachments/x.jpg',
        'http://localhost:8000/api/v1/maintenance-requests/req-1/attachments/y.jpg',
      ]);
      expect(auditEntry()).toMatchObject({
        after: { status: 'Resolved', resolveNote: 'Replaced the washer.', photos: 2 },
      });
    });

    it('refuses a fourth proof photo before uploading anything', async () => {
      const photos = Array.from({ length: MAX_MAINTENANCE_REQUEST_PHOTOS + 1 }, () => photo);

      await expect(service.resolveMaintenanceRequest('req-1', 'Done', photos, staff)).rejects.toThrow(
        new BadRequestException('Attach at most 3 photos.'),
      );
      expect(storage.uploadObject).not.toHaveBeenCalled();
      expectNothingChanged();
    });

    it('uploads nothing for a request that cannot be resolved', async () => {
      client.maintenanceRequest.findFirst.mockResolvedValue({ status: MaintenanceRequestStatus.OPEN });

      await expect(service.resolveMaintenanceRequest('req-1', 'Done', [photo], staff)).rejects.toThrow(
        new ConflictException('Start this request before resolving it.'),
      );
      expect(storage.uploadObject).not.toHaveBeenCalled();
    });

    it('deletes the uploaded proof when someone else resolved it meanwhile', async () => {
      given({ status: MaintenanceRequestStatus.RESOLVED }, { status: MaintenanceRequestStatus.IN_PROGRESS });
      storage.uploadObject.mockResolvedValue('maintenance-request-photos/x.jpg');

      await expect(service.resolveMaintenanceRequest('req-1', 'Done', [photo], staff)).rejects.toThrow(
        new ConflictException('This request is already resolved.'),
      );
      expect(storage.deleteObject).toHaveBeenCalledWith('maintenance-request-photos/x.jpg');
      expectNothingChanged();
    });

    it.each([
      [MaintenanceRequestStatus.OPEN, 'Start this request before resolving it.'],
      [MaintenanceRequestStatus.RESOLVED, 'This request is already resolved.'],
      [MaintenanceRequestStatus.CANCELLED, 'This request was cancelled.'],
    ])('refuses to resolve a request that is %s', async (status, message) => {
      given({ status });

      await expect(service.resolveMaintenanceRequest('req-1', 'Fixed', [], staff)).rejects.toThrow(
        new ConflictException(message),
      );
      expectNothingChanged();
    });
  });

  describe('resident cancel', () => {
    it('cancels their own open request without a reason', async () => {
      given(row, {
        status: MaintenanceRequestStatus.CANCELLED,
        cancelledAt: new Date('2026-09-15T04:00:00Z'),
        cancelledByResident: true,
      });

      const result = await service.cancelResidentMaintenanceRequest('resident-1', 'req-1', residentActor);

      expect(tx.maintenanceRequest.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'req-1', residentId: 'resident-1' } }),
      );
      const change = writtenChange();
      expect(change.data).toMatchObject({
        status: MaintenanceRequestStatus.CANCELLED,
        cancelledByUserId: 'resident-user',
        cancelledByResident: true,
      });
      expect(change.data.cancelledAt).toBeInstanceOf(Date);
      expect(result.cancelReason).toBeNull();
      expect(result.timeline.at(-1)).toMatchObject({ type: 'CANCELLED', byResident: true, note: null });
      expect(auditEntry()).toMatchObject({
        action: AuditAction.MAINTENANCE_REQUEST_CANCELLED,
        actor: residentActor,
        before: { status: 'Open' },
        after: { status: 'Cancelled' },
      });
    });

    it.each([
      [MaintenanceRequestStatus.IN_PROGRESS, 'Work on this request has started, so it can no longer be cancelled.'],
      [MaintenanceRequestStatus.RESOLVED, 'This request is already resolved, so it cannot be cancelled.'],
      [MaintenanceRequestStatus.CANCELLED, 'This request is already cancelled.'],
    ])('refuses one that is %s', async (status, message) => {
      given({ status });

      await expect(
        service.cancelResidentMaintenanceRequest('resident-1', 'req-1', residentActor),
      ).rejects.toThrow(new ConflictException(message));
      expectNothingChanged();
    });

    it("reads another resident's request as not found", async () => {
      tx.maintenanceRequest.findFirst.mockResolvedValue(null);

      await expect(
        service.cancelResidentMaintenanceRequest('resident-2', 'req-1', residentActor),
      ).rejects.toBeInstanceOf(NotFoundException);
      expectNothingChanged();
    });
  });

  describe('staff cancel', () => {
    it.each([
      [MaintenanceRequestStatus.OPEN, 'Open'],
      [MaintenanceRequestStatus.IN_PROGRESS, 'In progress'],
    ])('cancels a request that is %s, keeping the reason', async (status, label) => {
      given({ status }, { status: MaintenanceRequestStatus.CANCELLED });

      await service.cancelMaintenanceRequest('req-1', 'Duplicate of another request.', staff);

      expect(writtenChange().data).toMatchObject({
        status: MaintenanceRequestStatus.CANCELLED,
        cancelledByUserId: 'staff-1',
        cancelledByResident: false,
        cancelReason: 'Duplicate of another request.',
      });
      expect(auditEntry()).toMatchObject({
        action: AuditAction.MAINTENANCE_REQUEST_CANCELLED,
        actor: staff,
        before: { status: label },
        after: { status: 'Cancelled', cancelReason: 'Duplicate of another request.' },
      });
    });

    it.each([
      [MaintenanceRequestStatus.RESOLVED, 'This request is already resolved, so it cannot be cancelled.'],
      [MaintenanceRequestStatus.CANCELLED, 'This request is already cancelled.'],
    ])('refuses one that is %s', async (status, message) => {
      given({ status });

      await expect(service.cancelMaintenanceRequest('req-1', 'Duplicate', staff)).rejects.toThrow(
        new ConflictException(message),
      );
      expectNothingChanged();
    });

    it('shows the resident the reason', async () => {
      client.maintenanceRequest.findFirst.mockResolvedValue({
        ...row,
        status: MaintenanceRequestStatus.CANCELLED,
        cancelledAt: new Date('2026-09-15T04:00:00Z'),
        cancelReason: 'Duplicate of another request.',
      });

      const result = await service.getResidentMaintenanceRequest('resident-1', 'req-1');

      expect(result.cancelReason).toBe('Duplicate of another request.');
      expect(result.cancelledByResident).toBe(false);
      expect(result.timeline.at(-1)).toMatchObject({
        type: 'CANCELLED',
        byResident: false,
        note: 'Duplicate of another request.',
      });
    });
  });

  describe('reopen', () => {
    const input = { reopenNote: 'Still dripping.', photos: [], actor: residentActor };

    it('lets the resident reopen their own resolved request, keeping the round that failed', async () => {
      given(resolvedRow, {
        ...resolvedRow,
        status: MaintenanceRequestStatus.OPEN,
        reopenedAt: new Date('2026-09-16T01:00:00Z'),
        reopenNote: 'Still dripping.',
        reopenedByResident: true,
      });

      const result = await service.reopenResidentMaintenanceRequest('resident-1', 'req-1', input);

      const { data } = writtenChange();
      expect(data).toMatchObject({
        status: MaintenanceRequestStatus.OPEN,
        reopenNote: 'Still dripping.',
        reopenedByUserId: 'resident-user',
        reopenedByResident: true,
        reopenPhotoKeys: [],
      });
      expect(data.reopenedAt).toBeInstanceOf(Date);
      for (const kept of ['startedAt', 'resolvedAt', 'resolvedByUserId', 'resolveNote', 'resolutionPhotoKeys']) {
        expect(data).not.toHaveProperty(kept);
      }
      expect(tx.maintenanceRequestRound.create).toHaveBeenCalledWith({
        data: {
          organizationId: 'org-1',
          requestId: 'req-1',
          startedAt,
          startedByUserId: 'staff-1',
          resolvedAt,
          resolvedByUserId: 'staff-1',
          resolveNote: 'Cleared the trap.',
          resolutionPhotoKeys: ['maintenance-request-photos/fix.jpg'],
          reopenedAt: data.reopenedAt,
          reopenedByUserId: 'resident-user',
          reopenedByResident: true,
          reopenNote: 'Still dripping.',
          reopenPhotoKeys: [],
        },
      });
      expect(result.resolveNote).toBe('Cleared the trap.');
      expect(result.resolutionPhotoUrls).toHaveLength(1);
      expect(auditEntry()).toMatchObject({
        action: AuditAction.MAINTENANCE_REQUEST_REOPENED,
        actor: residentActor,
        before: { status: 'Resolved' },
        after: { status: 'Open', reopenNote: 'Still dripping.' },
      });
    });

    it('lets staff reopen one, with photos', async () => {
      given(resolvedRow, { ...resolvedRow, status: MaintenanceRequestStatus.OPEN });
      client.maintenanceRequest.findFirst.mockResolvedValueOnce({ status: MaintenanceRequestStatus.RESOLVED });
      storage.uploadObject.mockResolvedValue('maintenance-request-photos/again.jpg');

      await service.reopenMaintenanceRequest('req-1', { reopenNote: 'Tenant called.', photos: [photo], actor: staff });

      expect(writtenChange().data).toMatchObject({
        reopenedByUserId: 'staff-1',
        reopenedByResident: false,
        reopenPhotoKeys: ['maintenance-request-photos/again.jpg'],
      });
      expect(auditEntry()).toMatchObject({ actor: staff, after: { reopenNote: 'Tenant called.', photos: 1 } });
    });

    it.each([
      [MaintenanceRequestStatus.OPEN, 'This request is already open.'],
      [MaintenanceRequestStatus.IN_PROGRESS, 'This request is already in progress.'],
      [MaintenanceRequestStatus.CANCELLED, 'This request was cancelled, so it cannot be reopened. File a new one instead.'],
    ])('refuses one that is %s, for residents and staff alike', async (status, message) => {
      given({ status });

      await expect(service.reopenResidentMaintenanceRequest('resident-1', 'req-1', input)).rejects.toThrow(
        new ConflictException(message),
      );
      await expect(service.reopenMaintenanceRequest('req-1', { ...input, actor: staff })).rejects.toThrow(
        new ConflictException(message),
      );
      expectNothingChanged();
    });

    it("reads another resident's request as not found", async () => {
      client.maintenanceRequest.findFirst.mockResolvedValue(null);

      await expect(
        service.reopenResidentMaintenanceRequest('resident-2', 'req-1', { ...input, photos: [photo] }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(storage.uploadObject).not.toHaveBeenCalled();
    });

    it('refuses a fourth photo', async () => {
      const photos = Array.from({ length: MAX_MAINTENANCE_REQUEST_PHOTOS + 1 }, () => photo);

      await expect(
        service.reopenResidentMaintenanceRequest('resident-1', 'req-1', { ...input, photos }),
      ).rejects.toThrow(new BadRequestException('Attach at most 3 photos.'));
      expectNothingChanged();
    });
  });

  describe('property limits', () => {
    it.each([
      ['cancel', (limited: MaintenanceRequestsService) => limited.cancelMaintenanceRequest('req-1', 'Duplicate', staff)],
      [
        'reopen',
        (limited: MaintenanceRequestsService) =>
          limited.reopenMaintenanceRequest('req-1', { reopenNote: 'Again', photos: [], actor: staff }),
      ],
      ['attachment', (limited: MaintenanceRequestsService) => limited.getMaintenanceRequestAttachmentKey('req-1', 'fix.jpg')],
    ])('refuses %s at another property', async (_action, run) => {
      client.maintenanceRequest.findFirst.mockResolvedValue({ unit: { propertyId: 'prop-1' } });

      await expect(run(serviceFor(propertyScopeServiceFor(limitedTo('prop-2'))))).rejects.toMatchObject({ status: 403 });
      expectNothingChanged();
    });
  });

  describe('detail payload', () => {
    const reopenedAt = new Date('2026-09-16T01:00:00Z');
    const round = {
      id: 'round-1',
      startedAt,
      resolvedAt,
      resolveNote: 'Cleared the trap.',
      resolutionPhotoKeys: ['maintenance-request-photos/fix.jpg'],
      reopenedAt,
      reopenNote: 'Still dripping.',
      reopenPhotoKeys: ['maintenance-request-photos/again.jpg'],
      reopenedByResident: true,
      startedBy: { id: 'staff-1', name: 'Ops Manager' },
      resolvedBy: { id: 'staff-1', name: 'Ops Manager' },
      reopenedBy: { id: 'resident-user', name: 'Ace Pasiliao' },
    };
    const reopenedRow = {
      ...resolvedRow,
      status: MaintenanceRequestStatus.OPEN,
      reopenedAt,
      reopenNote: 'Still dripping.',
      reopenPhotoKeys: ['maintenance-request-photos/again.jpg'],
      reopenedByResident: true,
      rounds: [round],
    };

    it('gives the resident both photo sets, every note and date, and no staff names', async () => {
      client.maintenanceRequest.findFirst.mockResolvedValue(reopenedRow);

      const result = await service.getResidentMaintenanceRequest('resident-1', 'req-1');

      const base = 'http://localhost:8000/api/v1/portal/maintenance-requests/req-1';
      expect(result).toMatchObject({
        photoUrls: [`${base}/photos/0`, `${base}/photos/1`],
        resolutionPhotoUrls: [`${base}/attachments/fix.jpg`],
        reopenPhotoUrls: [`${base}/attachments/again.jpg`],
        resolveNote: 'Cleared the trap.',
        reopenNote: 'Still dripping.',
        cancelReason: null,
        startedAt,
        resolvedAt,
        reopenedAt,
        cancelledAt: null,
      });
      expect(JSON.stringify(result)).not.toContain('Ops Manager');
      expect(result.timeline).toEqual([
        { type: 'CREATED', at: row.createdAt, byResident: true, note: null, photoUrls: [] },
        { type: 'STARTED', at: startedAt, byResident: false, note: null, photoUrls: [] },
        {
          type: 'RESOLVED',
          at: resolvedAt,
          byResident: false,
          note: 'Cleared the trap.',
          photoUrls: [`${base}/attachments/fix.jpg`],
        },
        {
          type: 'REOPENED',
          at: reopenedAt,
          byResident: true,
          note: 'Still dripping.',
          photoUrls: [`${base}/attachments/again.jpg`],
        },
      ]);
    });

    it('keeps the first round in the timeline after a second resolution replaces it on the row', async () => {
      client.maintenanceRequest.findFirst.mockResolvedValue({
        ...reopenedRow,
        status: MaintenanceRequestStatus.RESOLVED,
        startedAt: new Date('2026-09-16T02:00:00Z'),
        resolvedAt: new Date('2026-09-16T03:00:00Z'),
        resolveNote: 'Replaced the faucet.',
        resolutionPhotoKeys: ['maintenance-request-photos/new.jpg'],
        resolvedBy: { id: 'staff-2', name: 'Plumber Lead' },
      });

      const { timeline } = await service.getMaintenanceRequest('req-1');

      expect(timeline.map((entry) => [entry.type, entry.note])).toEqual([
        ['CREATED', null],
        ['STARTED', null],
        ['RESOLVED', 'Cleared the trap.'],
        ['REOPENED', 'Still dripping.'],
        ['STARTED', null],
        ['RESOLVED', 'Replaced the faucet.'],
      ]);
      expect(timeline[2].by).toEqual({ id: 'staff-1', name: 'Ops Manager' });
      expect(timeline[2].photoUrls[0]).toContain('/attachments/fix.jpg');
      expect(timeline[5].by).toEqual({ id: 'staff-2', name: 'Plumber Lead' });
      expect(timeline[5].photoUrls[0]).toContain('/attachments/new.jpg');
    });

    it('reads an older request that has none of the new details', async () => {
      client.maintenanceRequest.findFirst.mockResolvedValue({
        ...row,
        status: MaintenanceRequestStatus.RESOLVED,
        startedAt,
        resolvedAt,
      });

      const result = await service.getMaintenanceRequest('req-1');

      expect(result.resolutionPhotoUrls).toEqual([]);
      expect(result.reopenPhotoUrls).toEqual([]);
      expect(result.timeline.map((entry) => entry.type)).toEqual(['CREATED', 'STARTED', 'RESOLVED']);
    });

    it('finds an attachment from this round or an earlier one, and nothing else', async () => {
      client.maintenanceRequest.findFirst.mockResolvedValue({
        resolutionPhotoKeys: ['maintenance-request-photos/new.jpg'],
        reopenPhotoKeys: ['maintenance-request-photos/again.jpg'],
        rounds: [round],
      });

      const find = (name: string) => service.getResidentMaintenanceRequestAttachmentKey('resident-1', 'req-1', name);

      await expect(find('new.jpg')).resolves.toBe('maintenance-request-photos/new.jpg');
      await expect(find('again.jpg')).resolves.toBe('maintenance-request-photos/again.jpg');
      await expect(find('fix.jpg')).resolves.toBe('maintenance-request-photos/fix.jpg');
      await expect(find('someone-else.jpg')).rejects.toBeInstanceOf(NotFoundException);
      await expect(find('maintenance-request-photos/new.jpg')).rejects.toBeInstanceOf(NotFoundException);
      expect(client.maintenanceRequest.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'req-1', residentId: 'resident-1' } }),
      );
    });
  });

  describe('required words', () => {
    const messagesFor = async (instance: object) =>
      (await validate(instance)).flatMap((error) => Object.values(error.constraints ?? {}));

    it.each([{}, { cancelReason: '' }, { cancelReason: '   ' }, { cancelReason: null }])(
      'refuses a staff cancel with %j',
      async (body) => {
        await expect(messagesFor(plainToInstance(CancelMaintenanceRequestDTO, body))).resolves.toContain(
          'Give a reason for cancelling this request.',
        );
      },
    );

    it.each([{}, { reopenNote: '' }, { reopenNote: ' \n ' }, { reopenNote: null }])(
      'refuses a reopen with %j',
      async (body) => {
        await expect(messagesFor(plainToInstance(ReopenMaintenanceRequestDTO, body))).resolves.toContain(
          'Say what still needs fixing.',
        );
      },
    );

    it('trims and caps both', async () => {
      const reason = plainToInstance(CancelMaintenanceRequestDTO, { cancelReason: '  Duplicate  ' });
      expect(reason.cancelReason).toBe('Duplicate');
      await expect(messagesFor(reason)).resolves.toEqual([]);

      const tooLong = [
        plainToInstance(CancelMaintenanceRequestDTO, { cancelReason: 'a'.repeat(MAX_CANCEL_REASON_LENGTH + 1) }),
        plainToInstance(ReopenMaintenanceRequestDTO, { reopenNote: 'a'.repeat(MAX_REOPEN_NOTE_LENGTH + 1) }),
      ];
      for (const body of tooLong) await expect(messagesFor(body)).resolves.toHaveLength(1);
    });
  });
});
