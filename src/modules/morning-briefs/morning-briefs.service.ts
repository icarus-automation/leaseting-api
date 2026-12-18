import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { INTERACTIVE_MODEL_TIMEOUT_MS, MorningBriefGenerator } from './brief/morning-brief-generator.service';
import { MorningBriefResponse, MorningBriefsResponse, toBriefResponse } from './morning-brief.response';
import { briefDue, localDay } from './schedule/brief-schedule';

export const BRIEF_TURNED_OFF = 'The morning brief is turned off. An admin can turn it on in Settings, under Organization.';

/**
 * The caller's view of today's briefs: one per property they work with, the
 * same brief everyone else sees, plus whether they have opened it.
 */
@Injectable()
export class MorningBriefsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly generator: MorningBriefGenerator,
  ) {}

  /**
   * Today's briefs, checked against the live records first. Once the send time
   * has passed every property has one; before it, only a brief someone asked
   * for early.
   */
  async list(userId: string, propertyId?: string): Promise<MorningBriefsResponse> {
    const scope = propertyId ? await this.propertyScope.assertProperty(propertyId) : await this.propertyScope.resolve();
    const organizationId = this.tenantPrisma.organizationId;
    const settings = await this.generator.settingsFor(organizationId);
    const now = new Date();
    const { due, clock } = briefDue(settings, now);
    const response = { ...settings, date: clock.date, due };
    if (!settings.enabled) return { ...response, briefs: [] };

    const briefs = await this.generator.syncBriefs(
      organizationId,
      { today: localDay(clock), now, timeZone: settings.timeZone },
      {
        propertyIds: propertyId ? [propertyId] : (scope.propertyIds ?? undefined),
        createMissing: due,
        modelTimeoutMs: INTERACTIVE_MODEL_TIMEOUT_MS,
      },
    );
    return { ...response, briefs: await this.withReads(briefs, userId) };
  }

  /** Writes the property's brief again now, from the live records. */
  async refresh(userId: string, propertyId: string): Promise<MorningBriefResponse> {
    await this.propertyScope.assertProperty(propertyId);
    const organizationId = this.tenantPrisma.organizationId;
    const settings = await this.generator.settingsFor(organizationId);
    if (!settings.enabled) throw new ConflictException(BRIEF_TURNED_OFF);

    const now = new Date();
    const { clock } = briefDue(settings, now);
    const [brief] = await this.generator.syncBriefs(
      organizationId,
      { today: localDay(clock), now, timeZone: settings.timeZone },
      { propertyIds: [propertyId], createMissing: true, force: true, modelTimeoutMs: INTERACTIVE_MODEL_TIMEOUT_MS },
    );
    if (!brief) throw new NotFoundException('Property not found');
    const [response] = await this.withReads([brief], userId);
    return response;
  }

  /** The caller opened the brief in full: their Dashboard card goes compact. */
  async markRead(userId: string, briefId: string): Promise<void> {
    const brief = await this.tenantPrisma.client.morningBrief.findUnique({
      where: { id: briefId },
      select: { id: true, propertyId: true },
    });
    if (!brief) throw new NotFoundException('Morning brief not found');
    await this.propertyScope.assertProperty(brief.propertyId);

    await this.tenantPrisma.client.morningBriefRead.upsert({
      where: { briefId_userId: { briefId, userId } },
      create: { briefId, userId, organizationId: this.tenantPrisma.organizationId },
      update: {},
    });
  }

  private async withReads(
    briefs: Awaited<ReturnType<MorningBriefGenerator['syncBriefs']>>,
    userId: string,
  ): Promise<MorningBriefResponse[]> {
    const reads = await this.tenantPrisma.client.morningBriefRead.findMany({
      where: { userId, briefId: { in: briefs.map((brief) => brief.id) } },
      select: { briefId: true, readAt: true },
    });
    const readAt = new Map(reads.map((read) => [read.briefId, read.readAt]));
    return briefs.map((brief) => toBriefResponse(brief, readAt.get(brief.id) ?? null));
  }
}
