import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { MaintenanceRequestStatus, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../../common/utils/lease-filters.util';
import { env } from '../../core/config/env.config';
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
  /** Authenticated photo routes on the caller's own surface, in upload order. */
  photoUrls: string[];
  resolveNote: string | null;
  startedAt: Date | null;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  leaseId: string;
  tenant: { id: string; firstName: string; lastName: string };
  unit: { id: string; unitNo: string; property: { id: string; name: string } };
}

/** Staff also see who moved the request along. Residence Care does not. */
export interface StaffMaintenanceRequestResponse extends MaintenanceRequestResponse {
  startedBy: { id: string; name: string } | null;
  resolvedBy: { id: string; name: string } | null;
}

const requestInclude = {
  tenant: { select: { id: true, firstName: true, lastName: true } },
  unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
} as const satisfies Prisma.MaintenanceRequestInclude;

const staffRequestInclude = {
  ...requestInclude,
  startedBy: { select: { id: true, name: true } },
  resolvedBy: { select: { id: true, name: true } },
} as const satisfies Prisma.MaintenanceRequestInclude;

type RequestRow = Prisma.MaintenanceRequestGetPayload<{ include: typeof requestInclude }>;
type StaffRequestRow = Prisma.MaintenanceRequestGetPayload<{ include: typeof staffRequestInclude }>;

// Ties are broken by id so a page boundary never repeats or skips a row.
const NEWEST_FIRST: Prisma.MaintenanceRequestOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
];

/** Where each surface streams photos from, under /api/v1. */
const PORTAL_PHOTO_ROUTE = 'portal/maintenance-requests';
const STAFF_PHOTO_ROUTE = 'maintenance-requests';

const REQUEST_NOT_FOUND = 'Maintenance request not found';

type TransitionConflicts = Partial<Record<MaintenanceRequestStatus, string>>;

/** Why Start was refused, keyed by the status the request actually holds. */
const START_CONFLICTS: TransitionConflicts = {
  [MaintenanceRequestStatus.IN_PROGRESS]: 'This request is already in progress.',
  [MaintenanceRequestStatus.RESOLVED]: 'This request is already resolved and cannot be restarted.',
};

/** Why Resolve was refused, keyed by the status the request actually holds. */
const RESOLVE_CONFLICTS: TransitionConflicts = {
  [MaintenanceRequestStatus.OPEN]: 'Start this request before resolving it.',
  [MaintenanceRequestStatus.RESOLVED]: 'This request is already resolved.',
};

/** The guarded update missed, yet the re-read shows a status it would have matched. */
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
    tenant: row.tenant,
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

/**
 * One maintenance request record behind two surfaces: Residence Care files and
 * reads its own, staff read the organization's queue and move requests
 * OPEN → IN_PROGRESS → RESOLVED.
 */
@Injectable()
export class MaintenanceRequestsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
  ) {}

  /**
   * Files a request against the tenant's lease in force today. Photos go to R2
   * first and are removed again if the row is not written, so a failed create
   * leaves nothing behind. A repeated Idempotency-Key returns the original
   * request instead of filing a duplicate.
   */
  async createTenantMaintenanceRequest(
    tenantId: string,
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
    const replay = replayKey ? await this.findReplay(tenantId, replayKey) : null;
    if (replay) return toPortalResponse(replay);

    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { tenantId, ...activeLeaseFilter(dateOnlyToday()) },
      orderBy: { startDate: 'desc' },
      select: { id: true, unitId: true },
    });
    if (!lease) throw new ConflictException('You need an active lease to report a maintenance issue.');

    const photoKeys = await this.uploadPhotos(photos);
    try {
      const created = await this.tenantPrisma.client.maintenanceRequest.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          tenantId,
          leaseId: lease.id,
          unitId: lease.unitId,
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
      // Two sends of one submit raced past the replay check: hand back the one that landed.
      const winner = replayKey && isUniqueViolation(error) ? await this.findReplay(tenantId, replayKey) : null;
      if (winner) return toPortalResponse(winner);
      throw error;
    }
  }

  async getTenantMaintenanceRequests(
    tenantId: string,
    query: FilterPortalMaintenanceRequestsDTO,
  ): Promise<PaginatedResponse<MaintenanceRequestResponse>> {
    const where: Prisma.MaintenanceRequestWhereInput = {
      tenantId,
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

  /** Another tenant's request reads as not found, never as forbidden. */
  async getTenantMaintenanceRequest(tenantId: string, id: string): Promise<MaintenanceRequestResponse> {
    const row = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: { id, tenantId },
      include: requestInclude,
    });
    if (!row) throw new NotFoundException(REQUEST_NOT_FOUND);
    return toPortalResponse(row);
  }

  async getTenantMaintenanceRequestPhotoKey(tenantId: string, id: string, index: number): Promise<string> {
    return this.findPhotoKey({ id, tenantId }, index);
  }

  async getAllMaintenanceRequests(
    query: FilterMaintenanceRequestsDTO,
  ): Promise<PaginatedResponse<StaffMaintenanceRequestResponse>> {
    const where: Prisma.MaintenanceRequestWhereInput = {
      ...(query.status && { status: query.status }),
      ...(query.tenantId && { tenantId: query.tenantId }),
      ...(query.unitId && { unitId: query.unitId }),
      ...(query.propertyId && { unit: { propertyId: query.propertyId } }),
    };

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
    return toStaffResponse(row);
  }

  async getMaintenanceRequestPhotoKey(id: string, index: number): Promise<string> {
    return this.findPhotoKey({ id }, index);
  }

  /**
   * OPEN → IN_PROGRESS. The expected status sits in the update's WHERE, so two
   * staff pressing Start at once cannot both win.
   */
  async startMaintenanceRequest(id: string, userId: string): Promise<StaffMaintenanceRequestResponse> {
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

  /** IN_PROGRESS → RESOLVED, with an optional note for the tenant. Guarded the same way as Start. */
  async resolveMaintenanceRequest(
    id: string,
    resolveNote: string | undefined,
    userId: string,
  ): Promise<StaffMaintenanceRequestResponse> {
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

  /** Runs after a guarded update matched nothing: missing request, or the wrong status. */
  private async refuseTransition(id: string, conflicts: TransitionConflicts): Promise<never> {
    const current = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: { id },
      select: { status: true },
    });
    if (!current) throw new NotFoundException(REQUEST_NOT_FOUND);
    throw new ConflictException(conflicts[current.status] ?? STALE_TRANSITION);
  }

  private async findReplay(tenantId: string, idempotencyKey: string): Promise<RequestRow | null> {
    return this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: { tenantId, idempotencyKey },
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

  /** All photos or none: if any upload fails, the ones that landed are deleted before the error surfaces. */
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
