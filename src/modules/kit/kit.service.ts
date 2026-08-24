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
   * Findings a human waved off that are still true today.
   *
   * The nightly sweep resolves anything whose condition has cleared, dismissed
   * or not, so everything here is a live issue somebody chose not to act on.
   * That distinction is the point: "all caught up" is only honest when there is
   * genuinely nothing left, and Kit was saying it to people who had closed
   * seven cards without touching one of them.
   */
  async getSetAsideEvents(): Promise<KitEventResponse[]> {
    return this.tenantPrisma.client.kitEvent.findMany({
      where: { status: KitEventStatus.DISMISSED },
      orderBy: [{ rank: 'desc' }, { dismissedAt: 'desc' }],
      take: MAX_ACTIVE_EVENTS,
      select: EVENT_SELECT,
    });
  }

  /**
   * Put a set-aside finding back in front of the user.
   *
   * Only DISMISSED rows move. A RESOLVED one is no longer true, and reopening
   * it would put a finding about a settled bill back on the dashboard — so
   * that case is filtered in the `where` rather than rejected, making a restore
   * the sweep beat to the punch a quiet no-op instead of an error nobody can
   * act on.
   */
  async restoreEvent(id: string): Promise<KitEventResponse> {
    await this.assertExists(id);

    await this.tenantPrisma.client.kitEvent.updateMany({
      where: { id, status: KitEventStatus.DISMISSED },
      data: { status: KitEventStatus.ACTIVE, dismissedById: null, dismissedAt: null },
    });
    return this.requireEvent(id);
  }

  /**
   * Mark one event handled. The row is kept, not deleted, so "was this seen
   * before the lease actually lapsed?" stays answerable. Idempotent: dismissing
   * an already-dismissed event is a no-op rather than an error.
   */
  async dismissEvent(id: string, userId: string): Promise<KitEventResponse> {
    await this.assertExists(id);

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

  /** RLS scopes by organization, so an id from another tenant is simply absent. */
  private async assertExists(id: string): Promise<void> {
    const event = await this.tenantPrisma.client.kitEvent.findFirst({
      where: { id },
      select: { id: true },
    });
    if (!event) throw new NotFoundException('Kit event not found');
  }

  private async requireEvent(id: string): Promise<KitEventResponse> {
    const event = await this.tenantPrisma.client.kitEvent.findFirst({
      where: { id },
      select: EVENT_SELECT,
    });
    if (!event) throw new NotFoundException('Kit event not found');
    return event;
  }
}
