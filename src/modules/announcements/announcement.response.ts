import { AnnouncementAudience, Prisma } from '@prisma/client';

import { isoDay } from '../audit-events/audit-display';
import { AnnouncementStatus, announcementStatusOf } from './announcement-status';

export interface AnnouncementResponse {
  id: string;
  title: string;
  body: string;
  status: AnnouncementStatus;
  audience: AnnouncementAudience;
  /** Null for an organization-wide notice. */
  property: { id: string; name: string } | null;
  /** Filled for UNITS only. */
  units: { id: string; unitNo: string }[];
  publishedAt: Date | null;
  /** The last day residents see it, as yyyy-mm-dd. Null keeps it up until it is removed. */
  expiresOn: string | null;
  /** When the title or message last changed after publishing. */
  editedAt: Date | null;
  removedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const announcementInclude = {
  property: { select: { id: true, name: true } },
  units: { select: { unit: { select: { id: true, unitNo: true } } }, orderBy: { unit: { unitNo: 'asc' } } },
} satisfies Prisma.AnnouncementInclude;

export type AnnouncementRow = Prisma.AnnouncementGetPayload<{ include: typeof announcementInclude }>;

export function toAnnouncementResponse(row: AnnouncementRow, today: Date): AnnouncementResponse {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    status: announcementStatusOf(row, today),
    audience: row.audience,
    property: row.property,
    units: row.units.map(({ unit }) => unit),
    publishedAt: row.publishedAt,
    expiresOn: isoDay(row.expiresOn),
    editedAt: row.editedAt,
    removedAt: row.removedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
