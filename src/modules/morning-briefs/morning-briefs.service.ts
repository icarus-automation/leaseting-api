import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { MorningBrief } from '@prisma/client';

import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { readTogether } from '../../core/database/tenant-context';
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
    private readonly prisma: PrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly generator: MorningBriefGenerator,
  ) {}

  /**
   * Today's briefs as they were last written. The scheduler and MorningBriefRefresher keep them
   * current, so opening the Dashboard reads no live records. Once the send time has passed every
   * property has a brief: one still missing, such as a new property's, is written here. Before
   * it, only a brief someone asked for early.
   */
  async list(userId: string, propertyId?: string): Promise<MorningBriefsResponse> {
    const scope = propertyId ? await this.propertyScope.assertProperty(propertyId) : await this.propertyScope.resolve();
    const organizationId = this.tenantPrisma.organizationId;
    const settings = await this.generator.settingsFor(organizationId);
    const now = new Date();
    const { due, clock } = briefDue(settings, now);
    const response = { ...settings, date: clock.date, due };
    if (!settings.enabled) return { ...response, briefs: [] };

    const today = localDay(clock);
    const stored = await this.readStored(today, userId, propertyId ? [propertyId] : scope.propertyIds);
    const missing = due ? stored.propertyIds.filter((id) => !stored.briefs.has(id)) : [];
    if (missing.length > 0) {
      const written = await this.generator.syncBriefs(
        organizationId,
        { today, now, timeZone: settings.timeZone },
        { propertyIds: missing, createMissing: true, modelTimeoutMs: INTERACTIVE_MODEL_TIMEOUT_MS },
      );
      for (const brief of written) stored.briefs.set(brief.propertyId, brief);
    }

    return {
      ...response,
      briefs: stored.propertyIds.flatMap((id) => {
        const brief = stored.briefs.get(id);
        return brief ? [toBriefResponse(brief, stored.readAt.get(brief.id) ?? null)] : [];
      }),
    };
  }

  /** The live properties by name, the briefs stored for `today`, and which of them the caller opened. */
  private async readStored(today: Date, userId: string, limitTo: readonly string[] | null) {
    const properties = limitTo && [...limitTo];
    const [listed, briefs, reads] = await readTogether(this.prisma, this.tenantPrisma.organizationId, (db) => [
      db.property.findMany({
        where: { isArchived: false, ...(properties && { id: { in: properties } }) },
        orderBy: { name: 'asc' },
        select: { id: true },
      }),
      db.morningBrief.findMany({ where: { briefDate: today, ...(properties && { propertyId: { in: properties } }) } }),
      db.morningBriefRead.findMany({
        where: { userId, brief: { briefDate: today } },
        select: { briefId: true, readAt: true },
      }),
    ]);
    return {
      propertyIds: listed.map((property) => property.id),
      briefs: new Map<string, MorningBrief>(briefs.map((brief) => [brief.propertyId, brief])),
      readAt: new Map(reads.map((read) => [read.briefId, read.readAt])),
    };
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
    const read = await this.tenantPrisma.client.morningBriefRead.findUnique({
      where: { briefId_userId: { briefId: brief.id, userId } },
      select: { readAt: true },
    });
    return toBriefResponse(brief, read?.readAt ?? null);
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
}
