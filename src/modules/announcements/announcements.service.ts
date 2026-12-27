import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AnnouncementAudience, AuditAction, AuditTargetType, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { changedFields, isoDay } from '../audit-events/audit-display';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { announcementStatusWhere } from './announcement-status';
import {
  AnnouncementResponse,
  AnnouncementRow,
  announcementInclude,
  toAnnouncementResponse,
} from './announcement.response';
import { AnnouncementContentDTO } from './dto/announcement-content.dto';
import { CreateAnnouncementDTO } from './dto/create-announcement.dto';
import { FilterAnnouncementsDTO } from './dto/filter-announcements.dto';

export const ANNOUNCEMENT_ERRORS = {
  notFound: 'Notice not found',
  removed: 'This notice was removed. Write a new one instead.',
  alreadyRemoved: 'This notice is already removed.',
  alreadyPublished: 'This notice is already published.',
  lastDayPassed: 'The last day has already passed. Choose today or later, or leave it empty.',
  notADay: 'Enter a real date for the last day.',
  propertyRequired: 'Choose the property this notice is for.',
  unitsRequired: 'Choose at least one unit.',
  everyPropertyNamesNone: 'A notice for every property cannot name a property or units.',
  propertyNamesNoUnits: 'A notice for a whole property cannot name units.',
  propertyNotFound: 'Property not found',
  unitsNotThere: 'Choose units at this property that are not archived.',
} as const;

/** Drafts first, then the latest published. */
const LATEST_FIRST: Prisma.AnnouncementOrderByWithRelationInput[] = [
  { publishedAt: { sort: 'desc', nulls: 'first' } },
  { createdAt: 'desc' },
  { id: 'desc' },
];

type Target = Pick<AnnouncementContentDTO, 'audience' | 'propertyId' | 'unitIds'>;

/** 400 for an audience that names too little or too much, before anything is read. */
function assertTargetShape({ audience, propertyId, unitIds = [] }: Target): void {
  if (audience === AnnouncementAudience.ORGANIZATION) {
    if (propertyId || unitIds.length > 0) throw new BadRequestException(ANNOUNCEMENT_ERRORS.everyPropertyNamesNone);
    return;
  }
  if (!propertyId) throw new BadRequestException(ANNOUNCEMENT_ERRORS.propertyRequired);
  if (audience === AnnouncementAudience.PROPERTY && unitIds.length > 0) {
    throw new BadRequestException(ANNOUNCEMENT_ERRORS.propertyNamesNoUnits);
  }
  if (audience === AnnouncementAudience.UNITS && unitIds.length === 0) {
    throw new BadRequestException(ANNOUNCEMENT_ERRORS.unitsRequired);
  }
}

/** `Date` rolls 2026-02-31 over to March, so the parsed day has to read back the same. */
function parseLastDay(expiresOn: string | null | undefined): Date | null {
  if (!expiresOn) return null;
  const day = new Date(`${expiresOn}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime()) || isoDay(day) !== expiresOn) {
    throw new BadRequestException(ANNOUNCEMENT_ERRORS.notADay);
  }
  return day;
}

function assertLastDayAhead(expiresOn: Date | null, today: Date): void {
  if (expiresOn && expiresOn < today) throw new BadRequestException(ANNOUNCEMENT_ERRORS.lastDayPassed);
}

function shownTo({ property, units }: AnnouncementRow): string {
  if (!property) return 'Every property';
  if (units.length === 0) return property.name;
  const unitNos = units.map(({ unit }) => unit.unitNo).join(', ');
  return `${property.name}, ${units.length === 1 ? 'unit' : 'units'} ${unitNos}`;
}

/** What the audit log keeps of a notice: the words, who could read them, and until when. */
function auditSnapshot(row: AnnouncementRow) {
  return { title: row.title, body: row.body, shownTo: shownTo(row), expiresOn: isoDay(row.expiresOn) };
}

/** Building notices as staff manage them. Residents read them through PortalAnnouncementsService. */
@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
  ) {}

  /** The notices at the caller's properties, and the organization-wide ones. */
  async getAnnouncements(query: FilterAnnouncementsDTO): Promise<PaginatedResponse<AnnouncementResponse>> {
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const today = dateOnlyToday();
    const where = scope.announcementWhere({
      AND: [
        query.status ? announcementStatusWhere(query.status, today) : {},
        query.propertyId ? { OR: [{ propertyId: null }, { propertyId: query.propertyId }] } : {},
      ],
    });

    const [rows, total] = await Promise.all([
      this.tenantPrisma.client.announcement.findMany({
        where,
        orderBy: LATEST_FIRST,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: announcementInclude,
      }),
      this.tenantPrisma.client.announcement.count({ where }),
    ]);
    return toPaginated(
      rows.map((row) => toAnnouncementResponse(row, today)),
      total,
      query,
    );
  }

  async createAnnouncement(body: CreateAnnouncementDTO, actor: AuditActor): Promise<AnnouncementResponse> {
    assertTargetShape(body);
    await this.assertCanReach(body.propertyId ?? null);
    const today = dateOnlyToday();
    const expiresOn = parseLastDay(body.expiresOn);
    assertLastDayAhead(expiresOn, today);
    const organizationId = this.tenantPrisma.organizationId;

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      await this.assertTargetExists(tx, body);
      const created = await tx.announcement.create({
        data: {
          organizationId,
          title: body.title,
          body: body.body,
          audience: body.audience,
          propertyId: body.propertyId ?? null,
          expiresOn,
          publishedAt: body.publish ? new Date() : null,
          units: { create: this.unitRows(body.unitIds) },
        },
        include: announcementInclude,
      });
      const action = body.publish ? AuditAction.ANNOUNCEMENT_PUBLISHED : AuditAction.ANNOUNCEMENT_CREATED;
      await this.record(tx, action, actor, created, { after: auditSnapshot(created) });
      return toAnnouncementResponse(created, today);
    });
  }

  /** Replaces what a draft or a published notice says and who it is for. Residents see the change right away. */
  async updateAnnouncement(
    id: string,
    body: AnnouncementContentDTO,
    actor: AuditActor,
  ): Promise<AnnouncementResponse> {
    assertTargetShape(body);
    const today = dateOnlyToday();
    const expiresOn = parseLastDay(body.expiresOn);

    return this.changeAnnouncement(id, async (tx, before) => {
      if (before.removedAt) throw new ConflictException(ANNOUNCEMENT_ERRORS.removed);
      await this.assertCanReach(body.propertyId ?? null);
      await this.assertTargetExists(tx, body, before);
      // An expired notice can still be reworded; only a newly chosen day has to be ahead.
      if (isoDay(expiresOn) !== isoDay(before.expiresOn)) assertLastDayAhead(expiresOn, today);

      const isReworded = body.title !== before.title || body.body !== before.body;
      const updated = await tx.announcement.update({
        where: { id: before.id },
        data: {
          title: body.title,
          body: body.body,
          audience: body.audience,
          propertyId: body.propertyId ?? null,
          expiresOn,
          ...(before.publishedAt && isReworded && { editedAt: new Date() }),
          units: { deleteMany: {}, create: this.unitRows(body.unitIds) },
        },
        include: announcementInclude,
      });

      const from = auditSnapshot(before);
      const to = auditSnapshot(updated);
      const changes = changedFields({
        title: [from.title, to.title],
        body: [from.body, to.body],
        shownTo: [from.shownTo, to.shownTo],
        expiresOn: [from.expiresOn, to.expiresOn],
      });
      if (changes) await this.record(tx, AuditAction.ANNOUNCEMENT_EDITED, actor, updated, changes);
      return toAnnouncementResponse(updated, today);
    });
  }

  async publishAnnouncement(id: string, actor: AuditActor): Promise<AnnouncementResponse> {
    const today = dateOnlyToday();
    return this.changeAnnouncement(id, async (tx, before) => {
      if (before.removedAt) throw new ConflictException(ANNOUNCEMENT_ERRORS.removed);
      if (before.publishedAt) throw new ConflictException(ANNOUNCEMENT_ERRORS.alreadyPublished);
      assertLastDayAhead(before.expiresOn, today);

      const published = await tx.announcement.update({
        where: { id: before.id },
        data: { publishedAt: new Date() },
        include: announcementInclude,
      });
      await this.record(tx, AuditAction.ANNOUNCEMENT_PUBLISHED, actor, published, { after: auditSnapshot(published) });
      return toAnnouncementResponse(published, today);
    });
  }

  /** Takes a notice away from residents for good. Staff still find it under Removed. */
  async removeAnnouncement(id: string, actor: AuditActor): Promise<AnnouncementResponse> {
    return this.changeAnnouncement(id, async (tx, before) => {
      if (before.removedAt) throw new ConflictException(ANNOUNCEMENT_ERRORS.alreadyRemoved);

      const removed = await tx.announcement.update({
        where: { id: before.id },
        data: { removedAt: new Date() },
        include: announcementInclude,
      });
      await this.record(tx, AuditAction.ANNOUNCEMENT_REMOVED, actor, removed, { before: auditSnapshot(before) });
      return toAnnouncementResponse(removed, dateOnlyToday());
    });
  }

  /** Runs `change` on a notice the caller may manage. The row lock makes two people acting at once take turns. */
  private async changeAnnouncement(
    id: string,
    change: (tx: Prisma.TransactionClient, before: AnnouncementRow) => Promise<AnnouncementResponse>,
  ): Promise<AnnouncementResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      await tx.$executeRaw`
        SELECT 1 FROM "announcements"
        WHERE "id" = ${id} AND "organization_id" = ${organizationId}
        FOR UPDATE
      `;
      const before = await tx.announcement.findFirst({ where: { id }, include: announcementInclude });
      if (!before) throw new NotFoundException(ANNOUNCEMENT_ERRORS.notFound);
      await this.assertCanReach(before.propertyId);
      return change(tx, before);
    });
  }

  /** An organization-wide notice reaches every property's residents, so it takes access to every property. */
  private async assertCanReach(propertyId: string | null): Promise<void> {
    if (propertyId) await this.propertyScope.assertProperty(propertyId);
    else await this.propertyScope.assertAllProperties();
  }

  /**
   * Foreign keys do not know about organizations, so the property and units are
   * looked up as the tenant. One archived after the notice went out may stay on
   * it, so its wording can still be fixed.
   */
  private async assertTargetExists(
    tx: Prisma.TransactionClient,
    { propertyId, unitIds = [] }: Target,
    before?: AnnouncementRow,
  ): Promise<void> {
    if (!propertyId) return;
    const properties = await tx.property.count({
      where: { id: propertyId, ...(propertyId !== before?.propertyId && { isArchived: false }) },
    });
    if (properties === 0) throw new NotFoundException(ANNOUNCEMENT_ERRORS.propertyNotFound);

    if (unitIds.length === 0) return;
    const alreadyNamed = before?.units.map(({ unit }) => unit.id) ?? [];
    const units = await tx.unit.count({
      where: { id: { in: unitIds }, propertyId, OR: [{ isArchived: false }, { id: { in: alreadyNamed } }] },
    });
    if (units !== unitIds.length) throw new BadRequestException(ANNOUNCEMENT_ERRORS.unitsNotThere);
  }

  private unitRows(unitIds: string[] = []): { organizationId: string; unitId: string }[] {
    return unitIds.map((unitId) => ({ organizationId: this.tenantPrisma.organizationId, unitId }));
  }

  private async record(
    tx: Prisma.TransactionClient,
    action: AuditAction,
    actor: AuditActor,
    row: AnnouncementRow,
    details: { before?: Prisma.InputJsonObject; after?: Prisma.InputJsonObject },
  ): Promise<void> {
    await this.audit.record(tx, {
      organizationId: this.tenantPrisma.organizationId,
      action,
      actor,
      target: { type: AuditTargetType.ANNOUNCEMENT, id: row.id, label: row.title },
      propertyId: row.propertyId,
      ...details,
    });
  }
}
