import { Injectable, NotFoundException } from '@nestjs/common';
import { KitEventStatus, KitEventType, KitSeverity } from '@prisma/client';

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
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async getActiveEvents(): Promise<KitEventResponse[]> {
    return this.tenantPrisma.client.kitEvent.findMany({
      where: { status: KitEventStatus.ACTIVE },
      orderBy: [{ rank: 'desc' }, { createdAt: 'asc' }],
      take: MAX_ACTIVE_EVENTS,
      select: EVENT_SELECT,
    });
  }

  async getSetAsideEvents(): Promise<KitEventResponse[]> {
    return this.tenantPrisma.client.kitEvent.findMany({
      where: { status: KitEventStatus.DISMISSED },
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
