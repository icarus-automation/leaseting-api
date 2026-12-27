import { Injectable, NotFoundException } from '@nestjs/common';
import { AnnouncementAudience, Prisma } from '@prisma/client';

import { PaginationQueryDTO } from '../../../common/dto/pagination-query.dto';
import { PaginatedResponse, toPaginated } from '../../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../../common/utils/date.util';
import { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import { ResidentHomes, residentAnnouncementWhere } from '../../announcements/announcement-status';
import { ANNOUNCEMENT_ERRORS } from '../../announcements/announcements.service';
import { isoDay } from '../../audit-events/audit-display';
import { activeLeaseFilter } from '../../leases/lease-filters.util';
import type { PortalAccountContext } from '../portal-session.service';

/** A building notice as a resident reads it. It never says which other units got it. */
export interface PortalAnnouncementResponse {
  id: string;
  title: string;
  body: string;
  audience: AnnouncementAudience;
  publishedAt: Date | null;
  /** When the title or message last changed after publishing. */
  editedAt: Date | null;
  /** The last day it is shown, as yyyy-mm-dd, or null. */
  expiresOn: string | null;
}

const PORTAL_ANNOUNCEMENT_SELECT = {
  id: true,
  title: true,
  body: true,
  audience: true,
  publishedAt: true,
  editedAt: true,
  expiresOn: true,
} satisfies Prisma.AnnouncementSelect;

type PortalAnnouncementRow = Prisma.AnnouncementGetPayload<{ select: typeof PORTAL_ANNOUNCEMENT_SELECT }>;

@Injectable()
export class PortalAnnouncementsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The active notices for this resident, latest first. */
  async getAnnouncements(
    ctx: PortalAccountContext,
    query: PaginationQueryDTO,
    today = dateOnlyToday(),
  ): Promise<PaginatedResponse<PortalAnnouncementResponse>> {
    return runInTenantTransaction(this.prisma, ctx.organizationId, async (tx) => {
      const where = residentAnnouncementWhere(await currentHomes(tx, ctx.residentId, today), today);
      const rows = await tx.announcement.findMany({
        where,
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        select: PORTAL_ANNOUNCEMENT_SELECT,
      });
      const total = await tx.announcement.count({ where });
      return toPaginated(rows.map(toPortalAnnouncement), total, query);
    });
  }

  /** Someone else's notice, a draft, an expired one and a removed one all answer the same 404. */
  async getAnnouncement(
    ctx: PortalAccountContext,
    id: string,
    today = dateOnlyToday(),
  ): Promise<PortalAnnouncementResponse> {
    return runInTenantTransaction(this.prisma, ctx.organizationId, async (tx) => {
      const homes = await currentHomes(tx, ctx.residentId, today);
      const row = await tx.announcement.findFirst({
        where: { AND: [{ id }, residentAnnouncementWhere(homes, today)] },
        select: PORTAL_ANNOUNCEMENT_SELECT,
      });
      if (!row) throw new NotFoundException(ANNOUNCEMENT_ERRORS.notFound);
      return toPortalAnnouncement(row);
    });
  }
}

/** Every unit the resident is on an active lease for or owns today: someone can rent one and own another. */
async function currentHomes(tx: Prisma.TransactionClient, residentId: string, today: Date): Promise<ResidentHomes> {
  const home = { unit: { select: { id: true, propertyId: true } } } as const;
  const leases = await tx.lease.findMany({ where: { residentId, ...activeLeaseFilter(today) }, select: home });
  const ownerships = await tx.unitOwnership.findMany({
    where: { residentId, startDate: { lte: today }, endDate: null },
    select: home,
  });
  const units = [...leases, ...ownerships].map(({ unit }) => unit);
  return {
    propertyIds: [...new Set(units.map((unit) => unit.propertyId))],
    unitIds: [...new Set(units.map((unit) => unit.id))],
  };
}

function toPortalAnnouncement(row: PortalAnnouncementRow): PortalAnnouncementResponse {
  return { ...row, expiresOn: isoDay(row.expiresOn) };
}
