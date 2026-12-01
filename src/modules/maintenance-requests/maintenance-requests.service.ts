import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, MaintenanceRequest, MaintenanceRequestStatus, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday, manilaDayRange } from '../../common/utils/date.util';
import { assertDateOrder, containsText, everyTerm, personNameTerm } from '../../common/utils/text-search.util';
import { activeLeaseFilter } from '../leases/lease-filters.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { CreateMaintenanceRequestDTO } from './dto/create-maintenance-request.dto';
import { FilterMaintenanceRequestsDTO } from './dto/filter-maintenance-requests.dto';
import { FilterPortalMaintenanceRequestsDTO } from './dto/filter-portal-maintenance-requests.dto';
import {
  MAINTENANCE_REQUEST_PHOTO_PREFIX,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_MAINTENANCE_REQUEST_PHOTOS,
  TOO_MANY_PHOTOS,
} from './maintenance-request.constants';
import {
  MaintenanceRequestResponse,
  PortalRequestRow,
  StaffMaintenanceRequestResponse,
  attachmentName,
  portalRequestInclude,
  staffRequestInclude,
  toPortalResponse,
  toStaffResponse,
} from './maintenance-request.response';

/** A word of the search box: in the title, notes, tenant's name or unit number. */
function maintenanceSearchTerm(term: string): Prisma.MaintenanceRequestWhereInput {
  return {
    OR: [
      { title: containsText(term) },
      { notes: containsText(term) },
      { resident: personNameTerm(term) },
      { unit: { unitNo: containsText(term) } },
    ],
  };
}

const NEWEST_FIRST: Prisma.MaintenanceRequestOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
];

const REQUEST_NOT_FOUND = 'Maintenance request not found';
const PHOTO_NOT_FOUND = 'Photo not found';

const STALE_TRANSITION = 'This request just changed. Refresh and try again.';

type TransitionConflicts = Partial<Record<MaintenanceRequestStatus, string>>;

const WAS_CANCELLED = 'This request was cancelled.';

const START_CONFLICTS: TransitionConflicts = {
  [MaintenanceRequestStatus.IN_PROGRESS]: 'This request is already in progress.',
  [MaintenanceRequestStatus.RESOLVED]: 'This request is already resolved. Reopen it before starting it again.',
  [MaintenanceRequestStatus.CANCELLED]: WAS_CANCELLED,
};

const RESOLVE_CONFLICTS: TransitionConflicts = {
  [MaintenanceRequestStatus.OPEN]: 'Start this request before resolving it.',
  [MaintenanceRequestStatus.RESOLVED]: 'This request is already resolved.',
  [MaintenanceRequestStatus.CANCELLED]: WAS_CANCELLED,
};

const CANCEL_CONFLICTS: TransitionConflicts = {
  [MaintenanceRequestStatus.RESOLVED]: 'This request is already resolved, so it cannot be cancelled.',
  [MaintenanceRequestStatus.CANCELLED]: 'This request is already cancelled.',
};

const RESIDENT_CANCEL_CONFLICTS: TransitionConflicts = {
  ...CANCEL_CONFLICTS,
  [MaintenanceRequestStatus.IN_PROGRESS]: 'Work on this request has started, so it can no longer be cancelled.',
};

const REOPEN_CONFLICTS: TransitionConflicts = {
  [MaintenanceRequestStatus.OPEN]: 'This request is already open.',
  [MaintenanceRequestStatus.IN_PROGRESS]: 'This request is already in progress.',
  [MaintenanceRequestStatus.CANCELLED]: 'This request was cancelled, so it cannot be reopened. File a new one instead.',
};

/** As the audit log shows them. */
const STATUS_LABEL: Record<MaintenanceRequestStatus, string> = {
  [MaintenanceRequestStatus.OPEN]: 'Open',
  [MaintenanceRequestStatus.IN_PROGRESS]: 'In progress',
  [MaintenanceRequestStatus.RESOLVED]: 'Resolved',
  [MaintenanceRequestStatus.CANCELLED]: 'Cancelled',
};

/** Which request a change is for. With a resident, only one of their own. */
interface RequestTarget {
  id: string;
  residentId?: string;
}

interface TransitionRule {
  from: readonly MaintenanceRequestStatus[];
  conflicts: TransitionConflicts;
}

interface Transition extends TransitionRule {
  to: MaintenanceRequestStatus;
  data: Prisma.MaintenanceRequestUncheckedUpdateInput;
  action: AuditAction;
  actor: AuditActor;
  /** What the audit entry keeps besides the status. */
  details?: Prisma.InputJsonObject;
  /** Further writes in the same transaction, given the request as it was. */
  also?: (tx: Prisma.TransactionClient, before: MaintenanceRequest) => Promise<void>;
}

const RESOLVE_RULE: TransitionRule = { from: [MaintenanceRequestStatus.IN_PROGRESS], conflicts: RESOLVE_CONFLICTS };
const REOPEN_RULE: TransitionRule = { from: [MaintenanceRequestStatus.RESOLVED], conflicts: REOPEN_CONFLICTS };

export interface ReopenInput {
  reopenNote: string;
  photos: Express.Multer.File[];
  actor: AuditActor;
}

function assertStatus(status: MaintenanceRequestStatus, rule: TransitionRule): void {
  if (!rule.from.includes(status)) throw new ConflictException(rule.conflicts[status] ?? STALE_TRANSITION);
}

function assertPhotoCount(photos: Express.Multer.File[]): void {
  if (photos.length > MAX_MAINTENANCE_REQUEST_PHOTOS) throw new BadRequestException(TOO_MANY_PHOTOS);
}

/** The audit log keeps how many photos went with a change, never their storage keys. */
function photoCount(photos: Express.Multer.File[]): Prisma.InputJsonObject {
  return photos.length > 0 ? { photos: photos.length } : {};
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class MaintenanceRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
  ) {}

  async createResidentMaintenanceRequest(
    residentId: string,
    body: CreateMaintenanceRequestDTO,
    photos: Express.Multer.File[],
    idempotencyKey?: string,
  ): Promise<MaintenanceRequestResponse> {
    assertPhotoCount(photos);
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
        include: portalRequestInclude,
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
        include: portalRequestInclude,
      }),
      this.tenantPrisma.client.maintenanceRequest.count({ where }),
    ]);

    return toPaginated(rows.map(toPortalResponse), total, query);
  }

  async getResidentMaintenanceRequest(residentId: string, id: string): Promise<MaintenanceRequestResponse> {
    const row = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: { id, residentId },
      include: portalRequestInclude,
    });
    if (!row) throw new NotFoundException(REQUEST_NOT_FOUND);
    return toPortalResponse(row);
  }

  async getResidentMaintenanceRequestPhotoKey(residentId: string, id: string, index: number): Promise<string> {
    return this.findPhotoKey({ id, residentId }, index);
  }

  async getResidentMaintenanceRequestAttachmentKey(residentId: string, id: string, name: string): Promise<string> {
    return this.findAttachmentKey({ id, residentId }, name);
  }

  /** A resident calls off their own request before anyone starts it. */
  async cancelResidentMaintenanceRequest(
    residentId: string,
    id: string,
    actor: AuditActor,
  ): Promise<MaintenanceRequestResponse> {
    await this.applyTransition(
      { id, residentId },
      {
        from: [MaintenanceRequestStatus.OPEN],
        to: MaintenanceRequestStatus.CANCELLED,
        conflicts: RESIDENT_CANCEL_CONFLICTS,
        data: { cancelledAt: new Date(), cancelledByUserId: actor.id, cancelledByResident: true },
        action: AuditAction.MAINTENANCE_REQUEST_CANCELLED,
        actor,
      },
    );
    return this.getResidentMaintenanceRequest(residentId, id);
  }

  /** A resident reports that their own resolved request is still not fixed. */
  async reopenResidentMaintenanceRequest(
    residentId: string,
    id: string,
    input: ReopenInput,
  ): Promise<MaintenanceRequestResponse> {
    await this.reopen({ id, residentId }, input);
    return this.getResidentMaintenanceRequest(residentId, id);
  }

  async getAllMaintenanceRequests(
    query: FilterMaintenanceRequestsDTO,
  ): Promise<PaginatedResponse<StaffMaintenanceRequestResponse>> {
    assertDateOrder(query.createdFrom, query.createdTo, ['createdFrom', 'createdTo']);
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const search = everyTerm(query.q, maintenanceSearchTerm);
    const where: Prisma.MaintenanceRequestWhereInput = scope.maintenanceRequestWhere({
      ...(query.status && { status: query.status }),
      ...(query.residentId && { residentId: query.residentId }),
      ...(query.unitId && { unitId: query.unitId }),
      ...(query.propertyId && { unit: { propertyId: query.propertyId } }),
      ...((query.createdFrom || query.createdTo) && {
        createdAt: {
          ...(query.createdFrom && { gte: manilaDayRange(query.createdFrom, query.createdFrom).start }),
          ...(query.createdTo && { lt: manilaDayRange(query.createdTo, query.createdTo).end }),
        },
      }),
      // Under AND: a unit number search would otherwise replace the property filter's `unit`.
      ...(search && { AND: [search] }),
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

  async getMaintenanceRequestAttachmentKey(id: string, name: string): Promise<string> {
    await this.assertRequestInScope(id);
    return this.findAttachmentKey({ id }, name);
  }

  async startMaintenanceRequest(id: string, actor: AuditActor): Promise<StaffMaintenanceRequestResponse> {
    await this.assertRequestInScope(id);
    await this.applyTransition(
      { id },
      {
        from: [MaintenanceRequestStatus.OPEN],
        to: MaintenanceRequestStatus.IN_PROGRESS,
        conflicts: START_CONFLICTS,
        data: { startedAt: new Date(), startedByUserId: actor.id },
        action: AuditAction.MAINTENANCE_REQUEST_STARTED,
        actor,
      },
    );
    return this.getMaintenanceRequest(id);
  }

  async resolveMaintenanceRequest(
    id: string,
    resolveNote: string | undefined,
    photos: Express.Multer.File[],
    actor: AuditActor,
  ): Promise<StaffMaintenanceRequestResponse> {
    await this.assertRequestInScope(id);
    const note = resolveNote || null;

    await this.withUploadedPhotos({ id }, RESOLVE_RULE, photos, (resolutionPhotoKeys) =>
      this.applyTransition(
        { id },
        {
          ...RESOLVE_RULE,
          to: MaintenanceRequestStatus.RESOLVED,
          data: { resolvedAt: new Date(), resolvedByUserId: actor.id, resolveNote: note, resolutionPhotoKeys },
          action: AuditAction.MAINTENANCE_REQUEST_RESOLVED,
          actor,
          details: { ...(note && { resolveNote: note }), ...photoCount(photos) },
        },
      ),
    );
    return this.getMaintenanceRequest(id);
  }

  async cancelMaintenanceRequest(
    id: string,
    cancelReason: string,
    actor: AuditActor,
  ): Promise<StaffMaintenanceRequestResponse> {
    await this.assertRequestInScope(id);
    await this.applyTransition(
      { id },
      {
        from: [MaintenanceRequestStatus.OPEN, MaintenanceRequestStatus.IN_PROGRESS],
        to: MaintenanceRequestStatus.CANCELLED,
        conflicts: CANCEL_CONFLICTS,
        data: { cancelledAt: new Date(), cancelledByUserId: actor.id, cancelledByResident: false, cancelReason },
        action: AuditAction.MAINTENANCE_REQUEST_CANCELLED,
        actor,
        details: { cancelReason },
      },
    );
    return this.getMaintenanceRequest(id);
  }

  async reopenMaintenanceRequest(id: string, input: ReopenInput): Promise<StaffMaintenanceRequestResponse> {
    await this.assertRequestInScope(id);
    await this.reopen({ id }, input);
    return this.getMaintenanceRequest(id);
  }

  /**
   * Puts a resolved request back in the queue. The row keeps its last start
   * and resolution, and the finished round is copied aside, so the next
   * resolution overwrites neither the note nor the proof of this one.
   */
  private async reopen(target: RequestTarget, { reopenNote, photos, actor }: ReopenInput): Promise<void> {
    await this.withUploadedPhotos(target, REOPEN_RULE, photos, (reopenPhotoKeys) => {
      const reopening = {
        reopenedAt: new Date(),
        reopenedByUserId: actor.id,
        reopenedByResident: target.residentId !== undefined,
        reopenNote,
        reopenPhotoKeys,
      };
      return this.applyTransition(target, {
        ...REOPEN_RULE,
        to: MaintenanceRequestStatus.OPEN,
        data: reopening,
        action: AuditAction.MAINTENANCE_REQUEST_REOPENED,
        actor,
        details: { reopenNote, ...photoCount(photos) },
        also: async (tx, before) => {
          // The database never holds a resolved request without both dates; this is for the compiler.
          if (!before.startedAt || !before.resolvedAt) throw new ConflictException(STALE_TRANSITION);
          await tx.maintenanceRequestRound.create({
            data: {
              organizationId: this.tenantPrisma.organizationId,
              requestId: before.id,
              startedAt: before.startedAt,
              startedByUserId: before.startedByUserId,
              resolvedAt: before.resolvedAt,
              resolvedByUserId: before.resolvedByUserId,
              resolveNote: before.resolveNote,
              resolutionPhotoKeys: before.resolutionPhotoKeys,
              ...reopening,
            },
          });
        },
      });
    });
  }

  /**
   * Moves a request from one status to another and records it in the audit
   * log, in one transaction. The row lock makes two people acting at once see
   * each other: the second gets the 409 for the status the first left.
   */
  private async applyTransition(target: RequestTarget, change: Transition): Promise<void> {
    const organizationId = this.tenantPrisma.organizationId;
    await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      await lockRequest(tx, organizationId, target.id);
      const before = await tx.maintenanceRequest.findFirst({
        where: target,
        include: { unit: { select: { propertyId: true } } },
      });
      if (!before) throw new NotFoundException(REQUEST_NOT_FOUND);
      assertStatus(before.status, change);

      await tx.maintenanceRequest.update({ where: { id: before.id }, data: { ...change.data, status: change.to } });
      await change.also?.(tx, before);
      await this.audit.record(tx, {
        organizationId,
        action: change.action,
        actor: change.actor,
        target: { type: AuditTargetType.MAINTENANCE_REQUEST, id: before.id, label: before.title },
        propertyId: before.unit.propertyId,
        before: { status: STATUS_LABEL[before.status] },
        after: { status: STATUS_LABEL[change.to], ...change.details },
      });
    });
  }

  /** Uploads nothing for a change that cannot happen, and leaves nothing behind for one that fails. */
  private async withUploadedPhotos(
    target: RequestTarget,
    rule: TransitionRule,
    photos: Express.Multer.File[],
    change: (photoKeys: string[]) => Promise<void>,
  ): Promise<void> {
    assertPhotoCount(photos);
    if (photos.length === 0) return change([]);

    const current = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: target,
      select: { status: true },
    });
    if (!current) throw new NotFoundException(REQUEST_NOT_FOUND);
    assertStatus(current.status, rule);

    const photoKeys = await this.uploadPhotos(photos);
    try {
      await change(photoKeys);
    } catch (error) {
      await this.deletePhotos(photoKeys);
      throw error;
    }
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

  private async findReplay(residentId: string, idempotencyKey: string): Promise<PortalRequestRow | null> {
    return this.tenantPrisma.client.maintenanceRequest.findFirst({
      where: { residentId, idempotencyKey },
      include: portalRequestInclude,
    });
  }

  private async findPhotoKey(where: Prisma.MaintenanceRequestWhereInput, index: number): Promise<string> {
    const row = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where,
      select: { photoKeys: true },
    });
    const key = row?.photoKeys[index];
    if (!key) throw new NotFoundException(PHOTO_NOT_FOUND);
    return key;
  }

  /** Completion proof and reopening photos, from this round or an earlier one. */
  private async findAttachmentKey(where: Prisma.MaintenanceRequestWhereInput, name: string): Promise<string> {
    const photoSets = { resolutionPhotoKeys: true, reopenPhotoKeys: true } as const;
    const row = await this.tenantPrisma.client.maintenanceRequest.findFirst({
      where,
      select: { ...photoSets, rounds: { select: photoSets } },
    });
    const key = row
      ? [row, ...row.rounds]
          .flatMap((source) => [...source.resolutionPhotoKeys, ...source.reopenPhotoKeys])
          .find((candidate) => attachmentName(candidate) === name)
      : undefined;
    if (!key) throw new NotFoundException(PHOTO_NOT_FOUND);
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

async function lockRequest(tx: Prisma.TransactionClient, organizationId: string, id: string): Promise<void> {
  await tx.$executeRaw`
    SELECT 1 FROM "maintenance_requests"
    WHERE "id" = ${id} AND "organization_id" = ${organizationId}
    FOR UPDATE
  `;
}
