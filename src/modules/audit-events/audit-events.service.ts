import { BadRequestException, Injectable } from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { manilaDayRange } from '../../common/utils/date.util';
import { PropertyScope } from '../../core/auth/property-scope';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { FilterAuditEventsDTO } from './dto/filter-audit-events.dto';

export interface AuditActor {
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
  before?: Prisma.InputJsonObject;
  after?: Prisma.InputJsonObject;
}

export interface AuditEventResponse {
  id: string;
  action: AuditAction;
  actor: { id: string | null; name: string | null; email: string | null };
  target: { type: AuditTargetType; id: string; label: string | null };
  before: Prisma.JsonValue;
  after: Prisma.JsonValue;
  createdAt: Date;
}

type AuditEventRow = Prisma.AuditEventGetPayload<object>;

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
        before: event.before ?? Prisma.DbNull,
        after: event.after ?? Prisma.DbNull,
      },
    });
  }

  /**
   * Every event in the organization. A viewer limited to properties still
   * sees them all, but not the names of properties outside their limits.
   */
  async getAuditEvents(
    query: FilterAuditEventsDTO,
    viewerScope: PropertyScope = PropertyScope.ALL,
  ): Promise<PaginatedResponse<AuditEventResponse>> {
    if (query.from && query.to && query.from > query.to) {
      throw new BadRequestException('`from` must be on or before `to`.');
    }

    const where: Prisma.AuditEventWhereInput = {
      organizationId: this.tenantPrisma.organizationId,
      ...(query.actorId && { actorUserId: query.actorId }),
      ...(query.action && { action: query.action }),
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
}

function toAuditEventResponse(event: AuditEventRow, viewerScope: PropertyScope): AuditEventResponse {
  return {
    id: event.id,
    action: event.action,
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
