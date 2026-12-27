import { Announcement, AnnouncementAudience, Prisma } from '@prisma/client';

/** Read from a notice's dates, never stored, so a notice expires by itself. */
export const ANNOUNCEMENT_STATUSES = ['DRAFT', 'ACTIVE', 'EXPIRED', 'REMOVED'] as const;

export type AnnouncementStatus = (typeof ANNOUNCEMENT_STATUSES)[number];

type AnnouncementDates = Pick<Announcement, 'publishedAt' | 'expiresOn' | 'removedAt'>;

/** `today` is the Manila day at UTC midnight (`dateOnlyToday`). The last day itself still counts as active. */
export function announcementStatusOf(dates: AnnouncementDates, today: Date): AnnouncementStatus {
  if (dates.removedAt) return 'REMOVED';
  if (!dates.publishedAt) return 'DRAFT';
  return dates.expiresOn && dates.expiresOn < today ? 'EXPIRED' : 'ACTIVE';
}

/** The same rules as {@link announcementStatusOf}, as a filter. */
export function announcementStatusWhere(status: AnnouncementStatus, today: Date): Prisma.AnnouncementWhereInput {
  switch (status) {
    case 'DRAFT':
      return { removedAt: null, publishedAt: null };
    case 'ACTIVE':
      return {
        removedAt: null,
        publishedAt: { not: null },
        OR: [{ expiresOn: null }, { expiresOn: { gte: today } }],
      };
    case 'EXPIRED':
      return { removedAt: null, publishedAt: { not: null }, expiresOn: { lt: today } };
    case 'REMOVED':
      return { removedAt: { not: null } };
  }
}

/** Where a resident lives or owns today. */
export interface ResidentHomes {
  propertyIds: string[];
  unitIds: string[];
}

/**
 * The only notices a resident can read: active ones for everyone, for a
 * property they have a home at, or for that home. Every portal read goes
 * through it. It goes by the stored audience, so a units notice that lost its
 * units reaches nobody instead of the whole property.
 */
export function residentAnnouncementWhere(homes: ResidentHomes, today: Date): Prisma.AnnouncementWhereInput {
  return {
    AND: [
      announcementStatusWhere('ACTIVE', today),
      {
        OR: [
          { audience: AnnouncementAudience.ORGANIZATION },
          { audience: AnnouncementAudience.PROPERTY, propertyId: { in: homes.propertyIds } },
          { audience: AnnouncementAudience.UNITS, units: { some: { unitId: { in: homes.unitIds } } } },
        ],
      },
    ],
  };
}
