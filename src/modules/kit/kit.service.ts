import { Injectable, NotFoundException } from '@nestjs/common';
import { KitEventStatus, KitEventType, KitSeverity } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';

/**
 * Generous ceiling: Kit renders one item plus an "N more" count, so this only
 * has to cover a realistic day's backlog, not the whole table.
 */
const MAX_ACTIVE_EVENTS = 50;

export interface KitEventResponse {
  id: string;
  type: KitEventType;
  severity: KitSeverity;
  /** Templated facts — always present. */
  message: string;
  /** LLM commentary — null whenever DeepSeek is unset or failed. */
  flavor: string | null;
  entityType: string;
  entityId: string;
  createdAt: Date;
}

const EVENT_SELECT = {
  id: true,
  type: true,
  severity: true,
  message: true,
  flavor: true,
  entityType: true,
  entityId: true,
  createdAt: true,
} as const;

/**
 * Read side of Kit. Every query goes through TenantPrismaService, so RLS binds
 * rows to the caller's organization — an id from another tenant simply isn't
 * found. Writes here are limited to dismissal; events themselves are only ever
 * created by the nightly KitRulesService sweep.
 */
@Injectable()
export class KitService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  /** Highest-ranked first — the card shows [0] and counts the rest. */
  async getActiveEvents(): Promise<KitEventResponse[]> {
    return this.tenantPrisma.client.kitEvent.findMany({
      where: { status: KitEventStatus.ACTIVE },
      orderBy: [{ rank: 'desc' }, { createdAt: 'asc' }],
      take: MAX_ACTIVE_EVENTS,
      select: EVENT_SELECT,
    });
  }

  /**
   * Mark one event handled. The row is kept, not deleted, so "was this seen
   * before the lease actually lapsed?" stays answerable. Idempotent: dismissing
   * an already-dismissed event is a no-op rather than an error.
   */
  async dismissEvent(id: string, userId: string): Promise<KitEventResponse> {
    const event = await this.tenantPrisma.client.kitEvent.findFirst({
      where: { id },
      select: { id: true },
    });
    if (!event) throw new NotFoundException('Kit event not found');

    return this.tenantPrisma.client.kitEvent.update({
      where: { id },
      data: {
        status: KitEventStatus.DISMISSED,
        dismissedById: userId,
        dismissedAt: new Date(),
      },
      select: EVENT_SELECT,
    });
  }
}
