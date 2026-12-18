import { BadRequestException, Injectable } from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { manilaDayRange } from '../../common/utils/date.util';
import { containsText, everyTerm, searchTerms } from '../../common/utils/text-search.util';
import { auditSearchNeedle, auditTermWhere, snapshotMatchSql, snapshotNeedle } from './audit-search';
import { PropertyScope } from '../../core/auth/property-scope';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { actionsForArea, areaOf, AuditArea } from './audit-areas';
import { FilterAuditEventsDTO } from './dto/filter-audit-events.dto';

export interface AuditActor {
  id: string;
  name: string;
  email: string;
}

/** A person who appears on an event the viewer can see. */
export interface AuditActorOption {
  id: string;
  name: string;
  email: string;
}

export interface AuditEventInput {
  organizationId: string;
  action: AuditAction;
  /** Null only for a change nobody signed in made. */
  actor: AuditActor | null;
  target: { type: AuditTargetType; id: string; label?: string | null };
  /** The property the target belongs to. Omit when it has none. */
  propertyId?: string | null;
  before?: Prisma.InputJsonObject;
  after?: Prisma.InputJsonObject;
}

export interface AuditEventResponse {
  id: string;
  action: AuditAction;
  area: AuditArea;
  propertyId: string | null;
  actor: { id: string | null; name: string | null; email: string | null };
  target: { type: AuditTargetType; id: string; label: string | null };
  before: Prisma.JsonValue;
  after: Prisma.JsonValue;
  createdAt: Date;
}

type AuditEventRow = Prisma.AuditEventGetPayload<object>;

/**
 * Writes one event in the change's own transaction. For code outside a Nest service,
 * such as parking pass billing, which cancels bills by itself; services use [record].
 */
export async function writeAuditEvent(tx: Prisma.TransactionClient, event: AuditEventInput): Promise<void> {
  await tx.auditEvent.create({
    data: {
      organizationId: event.organizationId,
      action: event.action,
      actorUserId: event.actor?.id ?? null,
      actorName: event.actor?.name ?? null,
      actorEmail: event.actor?.email ?? null,
      targetType: event.target.type,
      targetId: event.target.id,
      targetLabel: event.target.label ?? null,
      propertyId: event.propertyId ?? null,
      before: event.before ?? Prisma.DbNull,
      after: event.after ?? Prisma.DbNull,
    },
  });
}

/**
 * The organization's append-only change log. Events are written only by
 * [record], inside the transaction of the change they describe; the database
 * rejects any update or delete.
 */
@Injectable()
export class AuditEventsService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  /** `tx` must be the change's own transaction, with the organization's RLS context set. */
  async record(tx: Prisma.TransactionClient, event: AuditEventInput): Promise<void> {
    await writeAuditEvent(tx, event);
  }

  /**
   * Events the viewer may see. `audit_log:view` is organization-wide, so the
   * page opens for a property-limited viewer too, but rows for other
   * properties are left out. A null propertyId stays: team and organization
   * settings have no property, and older rows have none. Names inside a
   * snapshot still follow [hidePropertyNames].
   */
  async getAuditEvents(
    query: FilterAuditEventsDTO,
    viewerScope: PropertyScope = PropertyScope.ALL,
  ): Promise<PaginatedResponse<AuditEventResponse>> {
    if (query.from && query.to && query.from > query.to) {
      throw new BadRequestException('The start date must be on or before the end date.');
    }
    if (query.propertyId) viewerScope.assertIncludes(query.propertyId);

    const q = query.q?.trim();
    // An action outside the selected area matches nothing. Empty page, not an error.
    if (query.area && query.action && areaOf(query.action) !== query.area) {
      return toPaginated([], 0, query);
    }

    const where: Prisma.AuditEventWhereInput = {
      ...visibleTo(this.tenantPrisma.organizationId, viewerScope),
      ...(query.actorId && { actorUserId: query.actorId }),
      ...(query.action
        ? { action: query.action }
        : query.area && { action: { in: actionsForArea(query.area) } }),
      ...(query.propertyId && { propertyId: query.propertyId }),
      ...searchWhere(q, query.actor, await this.snapshotMatches(q)),
      ...((query.from || query.to) && {
        createdAt: {
          ...(query.from && { gte: manilaDayRange(query.from, query.from).start }),
          ...(query.to && { lt: manilaDayRange(query.to, query.to).end }),
        },
      }),
    };

    const client = this.tenantPrisma.client;
    const [events, total] = await Promise.all([
      client.auditEvent.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      client.auditEvent.count({ where }),
    ]);

    return toPaginated(
      events.map((event) => toAuditEventResponse(event, viewerScope)),
      total,
      query,
    );
  }

  /**
   * Event ids whose stored before/after text holds each snapshot word of `q`,
   * keyed by the word's needle. One batch, so `set_config` and the reads share
   * a connection and the organization's RLS applies to them.
   */
  private async snapshotMatches(q: string | undefined): Promise<Map<string, string[]>> {
    const needles = [...new Set(searchTerms(q).flatMap((term) => snapshotNeedle(term) ?? []))];
    if (needles.length === 0) return new Map();

    const { client, organizationId } = this.tenantPrisma;
    const [, ...matches] = (await client.$transaction([
      client.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`,
      ...needles.map((needle) => client.$queryRaw<{ id: string }[]>(snapshotMatchSql(organizationId, needle))),
    ])) as [number, ...{ id: string }[][]];

    return new Map(needles.map((needle, index) => [needle, matches[index].map((row) => row.id)]));
  }

  /** People on events this viewer can see, alphabetical by the stored name. */
  async listActors(viewerScope: PropertyScope = PropertyScope.ALL): Promise<AuditActorOption[]> {
    const rows = await this.tenantPrisma.client.auditEvent.findMany({
      where: { ...visibleTo(this.tenantPrisma.organizationId, viewerScope), actorUserId: { not: null } },
      distinct: ['actorUserId'],
      select: { actorUserId: true, actorName: true, actorEmail: true },
      orderBy: { actorName: 'asc' },
    });

    return rows.flatMap((row) =>
      row.actorUserId
        ? [{ id: row.actorUserId, name: row.actorName ?? row.actorEmail ?? 'Unknown', email: row.actorEmail ?? '' }]
        : [],
    );
  }
}

/**
 * Target and actor words, under AND: a limited viewer's visibility is an OR
 * on the same object, which a second OR would replace. A target word may
 * match the label, the action, the target type, or the snapshot.
 */
function searchWhere(
  target: string | undefined,
  actor: string | undefined,
  snapshotMatches: ReadonlyMap<string, readonly string[]>,
): Prisma.AuditEventWhereInput {
  const clauses = [
    everyTerm(target, (term) => auditTermWhere(term, snapshotMatches.get(auditSearchNeedle(term)))),
    everyTerm(actor, (term) => ({ OR: [{ actorName: containsText(term) }, { actorEmail: containsText(term) }] })),
  ].filter((clause) => clause !== null);
  return clauses.length ? { AND: clauses } : {};
}

function visibleTo(organizationId: string, viewerScope: PropertyScope): Prisma.AuditEventWhereInput {
  return {
    organizationId,
    ...(viewerScope.isLimited && {
      OR: [{ propertyId: null }, { propertyId: { in: [...(viewerScope.propertyIds ?? [])] } }],
    }),
  };
}

function toAuditEventResponse(event: AuditEventRow, viewerScope: PropertyScope): AuditEventResponse {
  return {
    id: event.id,
    action: event.action,
    area: areaOf(event.action),
    propertyId: event.propertyId,
    actor: { id: event.actorUserId, name: event.actorName, email: event.actorEmail },
    target: { type: event.targetType, id: event.targetId, label: event.targetLabel },
    before: hidePropertyNames(event.before, viewerScope),
    after: hidePropertyNames(event.after, viewerScope),
    createdAt: event.createdAt,
  };
}

/**
 * Nulls each `propertyNames[i]` whose `propertyIds[i]` is outside the
 * viewer's limits. The ids stay, so the entry still counts them, as the
 * member list does with "N more you can't see".
 */
function hidePropertyNames(snapshot: Prisma.JsonValue, viewerScope: PropertyScope): Prisma.JsonValue {
  if (!viewerScope.isLimited || !snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return snapshot;
  }
  const { propertyIds, propertyNames } = snapshot;
  if (!Array.isArray(propertyIds) || !Array.isArray(propertyNames)) return snapshot;

  return {
    ...snapshot,
    propertyNames: propertyNames.map((name, index) => {
      const propertyId = propertyIds[index];
      return typeof propertyId === 'string' && viewerScope.includes(propertyId) ? name : null;
    }),
  };
}
