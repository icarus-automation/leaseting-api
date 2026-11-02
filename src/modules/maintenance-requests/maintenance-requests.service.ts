import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { MaintenanceRequestStatus, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../leases/lease-filters.util';
import { env } from '../../core/config/env.config';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { CreateMaintenanceRequestDTO } from './dto/create-maintenance-request.dto';
import { FilterMaintenanceRequestsDTO } from './dto/filter-maintenance-requests.dto';
import { FilterPortalMaintenanceRequestsDTO } from './dto/filter-portal-maintenance-requests.dto';
import {
  MAINTENANCE_REQUEST_PHOTO_PREFIX,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_MAINTENANCE_REQUEST_PHOTOS,
} from './maintenance-request.constants';

export interface MaintenanceRequestResponse {
  id: string;
  title: string;
  notes: string;
  status: MaintenanceRequestStatus;
  photoUrls: string[];
  resolveNote: string | null;
  startedAt: Date | null;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** Exactly one of leaseId and ownershipId is set: the residence the request was filed through. */
  leaseId: string | null;
  ownershipId: string | null;
  resident: { id: string; firstName: string; lastName: string };
  unit: { id: string; unitNo: string; property: { id: string; name: string } };
}

export interface StaffMaintenanceRequestResponse extends MaintenanceRequestResponse {
  startedBy: { id: string; name: string } | null;
  resolvedBy: { id: string; name: string } | null;
}

const requestInclude = {
  resident: { select: { id: true, firstName: true, lastName: true } },
  unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
} as const satisfies Prisma.MaintenanceRequestInclude;

const staffRequestInclude = {
  ...requestInclude,
  startedBy: { select: { id: true, name: true } },
  resolvedBy: { select: { id: true, name: true } },
} as const satisfies Prisma.MaintenanceRequestInclude;

type RequestRow = Prisma.MaintenanceRequestGetPayload<{ include: typeof requestInclude }>;
type StaffRequestRow = Prisma.MaintenanceRequestGetPayload<{ include: typeof staffRequestInclude }>;

const NEWEST_FIRST: Prisma.MaintenanceRequestOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
];

const PORTAL_PHOTO_ROUTE = 'portal/maintenance-requests';
const STAFF_PHOTO_ROUTE = 'maintenance-requests';

const REQUEST_NOT_FOUND = 'Maintenance request not found';

type TransitionConflicts = Partial<Record<MaintenanceRequestStatus, string>>;

const START_CONFLICTS: TransitionConflicts = {
  [MaintenanceRequestStatus.IN_PROGRESS]: 'This request is already in progress.',
  [MaintenanceRequestStatus.RESOLVED]: 'This request is already resolved and cannot be restarted.',
};

const RESOLVE_CONFLICTS: TransitionConflicts = {
  [MaintenanceRequestStatus.OPEN]: 'Start this request before resolving it.',
  [MaintenanceRequestStatus.RESOLVED]: 'This request is already resolved.',
};

const STALE_TRANSITION = 'This request just changed. Refresh and try again.';

function toResponse(row: RequestRow, photoRoute: string): MaintenanceRequestResponse {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    status: row.status,
    photoUrls: row.photoKeys.map((_, index) => `${env.APP_URL}/api/v1/${photoRoute}/${row.id}/photos/${index}`),
    resolveNote: row.resolveNote,
    startedAt: row.startedAt,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    leaseId: row.leaseId,
    ownershipId: row.ownershipId,
    resident: row.resident,
    unit: row.unit,
  };
}

function toPortalResponse(row: RequestRow): MaintenanceRequestResponse {
  return toResponse(row, PORTAL_PHOTO_ROUTE);
}

function toStaffResponse(row: StaffRequestRow): StaffMaintenanceRequestResponse {
  return {
    ...toResponse(row, STAFF_PHOTO_ROUTE),
    startedBy: row.startedBy,
    resolvedBy: row.resolvedBy,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class MaintenanceRequestsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async createResidentMaintenanceRequest(
    residentId: string,
    body: CreateMaintenanceRequestDTO,
    photos: Express.Multer.File[],
    idempotencyKey?: string,
  ): Promise<MaintenanceRequestResponse> {
    if (photos.length > MAX_MAINTENANCE_REQUEST_PHOTOS) {
      throw new BadRequestException(`Attach at most ${MAX_MAINTENANCE_REQUEST_PHOTOS} photos.`);
    }
    if (idempotencyKey && idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new BadRequestException(`Idempotency-Key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`);
    }

    const replayKey = idempotencyKey || null;
    const replay = replayKey ? await this.findReplay(residentId, replayKey) : null;
    if (replay) return toPortalResponse(replay);

    // The same residence GET /portal/me reports: the active lease, else a current condo ownership.
    const today = dateOnlyToday();
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { residentId, ...activeLeaseFilter(today) },
      orderBy: { startDate: 'desc' },
      select: { id: true, unitId: true },
    });
    const ownership = lease
      ? null
      : await this.tenantPrisma.client.unitOwnership.findFirst({
          where: { residentId, startDate: { lte: today }, endDate: null },
          orderBy: { startDate: 'desc' },
          select: { id: true, unitId: true },
        });
    const residence = lease ?? ownership;
    if (!residence) {
      throw new ConflictException('You need an active lease or a unit you own to report a maintenance issue.');
    }

    const photoKeys = await this.uploadPhotos(photos);
    try {
      const created = await this.tenantPrisma.client.maintenanceRequest.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          residentId,
          leaseId: lease?.id ?? null,
          ownershipId: ownership?.id ?? null,
          unitId: residence.unitId,
          title: body.title,
          notes: body.notes,
          photoKeys,
          idempotencyKey: replayKey,
        },
        include: requestInclude,
      });
      return toPortalResponse(created);
    } catch (error) {
      await this.deletePhotos(photoKeys);
      const winner = replayKey && isUniqueViolation(error) ? await this.findReplay(residentId, replayKey) : null;
      if (winner) return toPortalResponse(winner);
      throw error;
    }
  }

  async getResidentMaintenanceRequests(
    residentId: string,
    query: FilterPortalMaintenanceRequestsDTO,
  ): Promise<PaginatedResponse<MaintenanceRequestResponse>> {
    const where: Prisma.MaintenanceRequestWhereInput = {
      residentId,
      ...(query.status && { status: query.status }),
    };

    const [rows, total] = await Promise.all([
      this.tenantPrisma.client.maintenanceRequest.findMany({
        where,
        orderBy: NEWEST_FIRST,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: requestInclude,
      }),
      this.tenantPrisma.client.maintenanceRequest.count({ where }),
    ]);

    return toPaginated(rows.map(toPortalResponse), total, query);
  }

  async getResidentMaintenanceRequest(residentId: string, id: string): Promise<MaintenanceRequestResponse> {
    const row = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: { id, residentId },
      include: requestInclude,
    });
    if (!row) throw new NotFoundException(REQUEST_NOT_FOUND);
    return toPortalResponse(row);
  }

  async getResidentMaintenanceRequestPhotoKey(residentId: string, id: string, index: number): Promise<string> {
    return this.findPhotoKey({ id, residentId }, index);
  }

  async getAllMaintenanceRequests(
    query: FilterMaintenanceRequestsDTO,
  ): Promise<PaginatedResponse<StaffMaintenanceRequestResponse>> {
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const where: Prisma.MaintenanceRequestWhereInput = scope.maintenanceRequestWhere({
      ...(query.status && { status: query.status }),
      ...(query.residentId && { residentId: query.residentId }),
      ...(query.unitId && { unitId: query.unitId }),
      ...(query.propertyId && { unit: { propertyId: query.propertyId } }),
    });

    const [rows, total] = await Promise.all([
      this.tenantPrisma.client.maintenanceRequest.findMany({
        where,
        orderBy: NEWEST_FIRST,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: staffRequestInclude,
      }),
      this.tenantPrisma.client.maintenanceRequest.count({ where }),
    ]);

    return toPaginated(rows.map(toStaffResponse), total, query);
  }

  async getMaintenanceRequest(id: string): Promise<StaffMaintenanceRequestResponse> {
    const row = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: { id },
      include: staffRequestInclude,
    });
    if (!row) throw new NotFoundException(REQUEST_NOT_FOUND);
    await this.propertyScope.assertProperty(row.unit.property.id);
    return toStaffResponse(row);
  }

  async getMaintenanceRequestPhotoKey(id: string, index: number): Promise<string> {
    await this.assertRequestInScope(id);
    return this.findPhotoKey({ id }, index);
  }

  async startMaintenanceRequest(id: string, userId: string): Promise<StaffMaintenanceRequestResponse> {
    await this.assertRequestInScope(id);
    const { count } = await this.tenantPrisma.client.maintenanceRequest.updateMany({
      where: { id, status: MaintenanceRequestStatus.OPEN },
      data: {
        status: MaintenanceRequestStatus.IN_PROGRESS,
        startedAt: new Date(),
        startedByUserId: userId,
      },
    });
    if (count === 0) await this.refuseTransition(id, START_CONFLICTS);
    return this.getMaintenanceRequest(id);
  }

  async resolveMaintenanceRequest(
    id: string,
    resolveNote: string | undefined,
    userId: string,
  ): Promise<StaffMaintenanceRequestResponse> {
    await this.assertRequestInScope(id);
    const { count } = await this.tenantPrisma.client.maintenanceRequest.updateMany({
      where: { id, status: MaintenanceRequestStatus.IN_PROGRESS },
      data: {
        status: MaintenanceRequestStatus.RESOLVED,
        resolvedAt: new Date(),
        resolvedByUserId: userId,
        resolveNote: resolveNote || null,
      },
    });
    if (count === 0) await this.refuseTransition(id, RESOLVE_CONFLICTS);
    return this.getMaintenanceRequest(id);
  }

  /**
   * 403 for a request at a property outside the caller's limits (404 if it
   * does not exist). Free for callers without limits.
   */
  private async assertRequestInScope(id: string): Promise<void> {
    const scope = await this.propertyScope.resolve();
    if (!scope.isLimited) return;
    const row = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: { id },
      select: { unit: { select: { propertyId: true } } },
    });
    if (!row) throw new NotFoundException(REQUEST_NOT_FOUND);
    scope.assertIncludes(row.unit.propertyId);
  }

  private async refuseTransition(id: string, conflicts: TransitionConflicts): Promise<never> {
    const current = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: { id },
      select: { status: true },
    });
    if (!current) throw new NotFoundException(REQUEST_NOT_FOUND);
    throw new ConflictException(conflicts[current.status] ?? STALE_TRANSITION);
  }

  private async findReplay(residentId: string, idempotencyKey: string): Promise<RequestRow | null> {
    return this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: { residentId, idempotencyKey },
      include: requestInclude,
    });
  }

  private async findPhotoKey(where: Prisma.MaintenanceRequestWhereInput, index: number): Promise<string> {
    const row = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where,
      select: { photoKeys: true },
    });
    const key = row?.photoKeys[index];
    if (!key) throw new NotFoundException('Photo not found');
    return key;
  }

  private async uploadPhotos(photos: Express.Multer.File[]): Promise<string[]> {
    const uploads = await Promise.allSettled(
      photos.map((photo) => this.storage.uploadObject(photo, MAINTENANCE_REQUEST_PHOTO_PREFIX)),
    );
    const keys = uploads.flatMap((upload) => (upload.status === 'fulfilled' ? [upload.value] : []));
    const failure = uploads.find((upload): upload is PromiseRejectedResult => upload.status === 'rejected');
    if (!failure) return keys;

    await this.deletePhotos(keys);
    throw failure.reason;
  }

  private async deletePhotos(keys: string[]): Promise<void> {
    await Promise.all(keys.map((key) => this.storage.deleteObject(key)));
  }
}
