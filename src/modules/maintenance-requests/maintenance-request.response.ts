import { posix } from 'node:path';

import { MaintenanceRequestStatus, Prisma } from '@prisma/client';

import { env } from '../../core/config/env.config';

export type MaintenanceTimelineType = 'CREATED' | 'STARTED' | 'RESOLVED' | 'REOPENED' | 'CANCELLED';

interface RequestActor {
  id: string;
  name: string;
}

/** One thing that happened to a request. A reopened request keeps its earlier rounds here. */
export interface MaintenanceTimelineEntry {
  type: MaintenanceTimelineType;
  at: Date;
  /** The resident did this themselves; otherwise the building's staff did. */
  byResident: boolean;
  /** The resolve note, reopen note or cancel reason. */
  note: string | null;
  photoUrls: string[];
}

export interface StaffMaintenanceTimelineEntry extends MaintenanceTimelineEntry {
  /** Null for the filing itself, and when that login no longer exists. */
  by: RequestActor | null;
}

export interface MaintenanceRequestResponse {
  id: string;
  title: string;
  notes: string;
  status: MaintenanceRequestStatus;
  /** Photos of the problem, sent when it was filed. */
  photoUrls: string[];
  /** Completion proof of the latest resolution. */
  resolutionPhotoUrls: string[];
  /** Photos sent with the latest reopening. */
  reopenPhotoUrls: string[];
  resolveNote: string | null;
  cancelReason: string | null;
  reopenNote: string | null;
  /** After a reopening, the start and resolution of the last round until the next one overwrites them. */
  startedAt: Date | null;
  resolvedAt: Date | null;
  cancelledAt: Date | null;
  reopenedAt: Date | null;
  cancelledByResident: boolean;
  reopenedByResident: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** Exactly one of leaseId and ownershipId is set: the residence the request was filed through. */
  leaseId: string | null;
  ownershipId: string | null;
  resident: { id: string; firstName: string; lastName: string };
  unit: { id: string; unitNo: string; property: { id: string; name: string } };
  /** Everything that happened, oldest first. */
  timeline: MaintenanceTimelineEntry[];
}

export interface StaffMaintenanceRequestResponse extends MaintenanceRequestResponse {
  startedBy: RequestActor | null;
  resolvedBy: RequestActor | null;
  cancelledBy: RequestActor | null;
  reopenedBy: RequestActor | null;
  timeline: StaffMaintenanceTimelineEntry[];
}

const actorSelect = { select: { id: true, name: true } } as const;

const OLDEST_ROUND_FIRST: Prisma.MaintenanceRequestRoundOrderByWithRelationInput[] = [
  { reopenedAt: 'asc' },
  { id: 'asc' },
];

const residenceInclude = {
  resident: { select: { id: true, firstName: true, lastName: true } },
  unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
} as const satisfies Prisma.MaintenanceRequestInclude;

/** What the resident's own views need: nothing that names staff. */
export const portalRequestInclude = {
  ...residenceInclude,
  rounds: { orderBy: OLDEST_ROUND_FIRST },
} satisfies Prisma.MaintenanceRequestInclude;

export const staffRequestInclude = {
  ...residenceInclude,
  startedBy: actorSelect,
  resolvedBy: actorSelect,
  cancelledBy: actorSelect,
  reopenedBy: actorSelect,
  rounds: {
    orderBy: OLDEST_ROUND_FIRST,
    include: { startedBy: actorSelect, resolvedBy: actorSelect, reopenedBy: actorSelect },
  },
} satisfies Prisma.MaintenanceRequestInclude;

export type PortalRequestRow = Prisma.MaintenanceRequestGetPayload<{ include: typeof portalRequestInclude }>;
export type StaffRequestRow = Prisma.MaintenanceRequestGetPayload<{ include: typeof staffRequestInclude }>;

const PORTAL_ROUTE = 'portal/maintenance-requests';
const STAFF_ROUTE = 'maintenance-requests';

interface TimelineStep {
  type: MaintenanceTimelineType;
  at: Date;
  byResident: boolean;
  note: string | null;
  photoKeys: string[];
  by: RequestActor | null;
}

/** Staff did it, with no note or photos, unless the caller says otherwise. */
function step(fields: Pick<TimelineStep, 'type' | 'at'> & Partial<TimelineStep>): TimelineStep {
  return { byResident: false, note: null, photoKeys: [], by: null, ...fields };
}

/** Portal rows load no users, so on them nobody is named. */
interface RoundActors {
  startedBy?: RequestActor | null;
  resolvedBy?: RequestActor | null;
  reopenedBy?: RequestActor | null;
}

type RoundRow = PortalRequestRow['rounds'][number] & RoundActors;
type RequestRow = Omit<PortalRequestRow, 'rounds'> &
  RoundActors & { cancelledBy?: RequestActor | null; rounds: RoundRow[] };

function roundSteps(round: RoundRow): TimelineStep[] {
  return [
    step({ type: 'STARTED', at: round.startedAt, by: round.startedBy ?? null }),
    step({
      type: 'RESOLVED',
      at: round.resolvedAt,
      note: round.resolveNote,
      photoKeys: round.resolutionPhotoKeys,
      by: round.resolvedBy ?? null,
    }),
    step({
      type: 'REOPENED',
      at: round.reopenedAt,
      note: round.reopenNote,
      photoKeys: round.reopenPhotoKeys,
      byResident: round.reopenedByResident,
      by: round.reopenedBy ?? null,
    }),
  ];
}

/** Until the next start, the row still carries its last round, which `rounds` already lists. */
function currentSteps(row: RequestRow): TimelineStep[] {
  const { reopenedAt, startedAt, resolvedAt, cancelledAt } = row;
  const isThisRound = (at: Date): boolean => reopenedAt === null || at > reopenedAt;
  const steps: TimelineStep[] = [];

  if (startedAt && isThisRound(startedAt)) {
    steps.push(step({ type: 'STARTED', at: startedAt, by: row.startedBy ?? null }));
  }
  if (resolvedAt && isThisRound(resolvedAt)) {
    steps.push(
      step({
        type: 'RESOLVED',
        at: resolvedAt,
        note: row.resolveNote,
        photoKeys: row.resolutionPhotoKeys,
        by: row.resolvedBy ?? null,
      }),
    );
  }
  if (cancelledAt) {
    steps.push(
      step({
        type: 'CANCELLED',
        at: cancelledAt,
        note: row.cancelReason,
        byResident: row.cancelledByResident,
        by: row.cancelledBy ?? null,
      }),
    );
  }
  return steps;
}

function timelineSteps(row: RequestRow): TimelineStep[] {
  return [
    step({ type: 'CREATED', at: row.createdAt, byResident: true }),
    ...row.rounds.flatMap(roundSteps),
    ...currentSteps(row),
  ];
}

/**
 * The stored file's own name, so a URL always shows the same photo. An index
 * would show another one after a second resolution replaces the proof.
 */
export function attachmentName(key: string): string {
  return posix.basename(key);
}

function attachmentUrls(route: string, id: string, keys: string[]): string[] {
  return keys.map((key) => `${env.APP_URL}/api/v1/${route}/${id}/attachments/${encodeURIComponent(attachmentName(key))}`);
}

function toResponse(row: RequestRow, route: string): Omit<MaintenanceRequestResponse, 'timeline'> {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    status: row.status,
    photoUrls: row.photoKeys.map((_, index) => `${env.APP_URL}/api/v1/${route}/${row.id}/photos/${index}`),
    resolutionPhotoUrls: attachmentUrls(route, row.id, row.resolutionPhotoKeys),
    reopenPhotoUrls: attachmentUrls(route, row.id, row.reopenPhotoKeys),
    resolveNote: row.resolveNote,
    cancelReason: row.cancelReason,
    reopenNote: row.reopenNote,
    startedAt: row.startedAt,
    resolvedAt: row.resolvedAt,
    cancelledAt: row.cancelledAt,
    reopenedAt: row.reopenedAt,
    cancelledByResident: row.cancelledByResident,
    reopenedByResident: row.reopenedByResident,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    leaseId: row.leaseId,
    ownershipId: row.ownershipId,
    resident: row.resident,
    unit: row.unit,
  };
}

export function toPortalResponse(row: PortalRequestRow): MaintenanceRequestResponse {
  return {
    ...toResponse(row, PORTAL_ROUTE),
    timeline: timelineSteps(row).map(({ type, at, byResident, note, photoKeys }) => ({
      type,
      at,
      byResident,
      note,
      photoUrls: attachmentUrls(PORTAL_ROUTE, row.id, photoKeys),
    })),
  };
}

export function toStaffResponse(row: StaffRequestRow): StaffMaintenanceRequestResponse {
  return {
    ...toResponse(row, STAFF_ROUTE),
    startedBy: row.startedBy,
    resolvedBy: row.resolvedBy,
    cancelledBy: row.cancelledBy,
    reopenedBy: row.reopenedBy,
    timeline: timelineSteps(row).map(({ photoKeys, ...entry }) => ({
      ...entry,
      photoUrls: attachmentUrls(STAFF_ROUTE, row.id, photoKeys),
    })),
  };
}
