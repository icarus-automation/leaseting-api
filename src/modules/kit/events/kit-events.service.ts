import { Injectable, NotFoundException } from '@nestjs/common';
import { KitEventStatus, KitEventType, KitSeverity, Prisma } from '@prisma/client';

import { propertyAccessDenied } from '../../../core/auth/property-scope';
import { PropertyScopeService } from '../../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';

const MAX_ACTIVE_EVENTS = 50;

export interface KitEventResponse {
  id: string;
  type: KitEventType;
  severity: KitSeverity;
  message: string;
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

@Injectable()
export class KitService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async getActiveEvents(): Promise<KitEventResponse[]> {
    return this.tenantPrisma.client.kitEvent.findMany({
      where: await this.visibleWhere({ status: KitEventStatus.ACTIVE }),
      orderBy: [{ rank: 'desc' }, { createdAt: 'asc' }],
      take: MAX_ACTIVE_EVENTS,
      select: EVENT_SELECT,
    });
  }

  async getSetAsideEvents(): Promise<KitEventResponse[]> {
    return this.tenantPrisma.client.kitEvent.findMany({
      where: await this.visibleWhere({ status: KitEventStatus.DISMISSED }),
      orderBy: [{ rank: 'desc' }, { dismissedAt: 'desc' }],
      take: MAX_ACTIVE_EVENTS,
      select: EVENT_SELECT,
    });
  }

  async restoreEvent(id: string): Promise<KitEventResponse> {
    await this.assertExists(id);

    await this.tenantPrisma.client.kitEvent.updateMany({
      where: { id, status: KitEventStatus.DISMISSED },
      data: { status: KitEventStatus.ACTIVE, dismissedById: null, dismissedAt: null },
    });
    return this.requireEvent(id);
  }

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

  /** 404 for an unknown event, 403 for one about a property outside the caller's limits. */
  private async assertExists(id: string): Promise<void> {
    const event = await this.tenantPrisma.client.kitEvent.findFirst({
      where: { id },
      select: { id: true },
    });
    if (!event) throw new NotFoundException('Kit event not found');

    const scope = await this.propertyScope.resolve();
    if (!scope.isLimited) return;
    const visible = await this.tenantPrisma.client.kitEvent.count({ where: await this.visibleWhere({ id }) });
    if (visible === 0) throw propertyAccessDenied();
  }

  /** Events the caller may see: all of them, or with limits only those about their properties alone. */
  private async visibleWhere(where: Prisma.KitEventWhereInput): Promise<Prisma.KitEventWhereInput> {
    const scope = await this.propertyScope.resolve();
    if (!scope.isLimited) return where;

    const outside = await this.tenantPrisma.client.property.findMany({
      where: { id: { notIn: [...(scope.propertyIds ?? [])] } },
      select: { id: true },
    });
    return scope.kitEventWhere(
      where,
      outside.map((property) => property.id),
    );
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
