import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { MorningBriefGenerator } from './brief/morning-brief-generator.service';
import type { UpdateMorningBriefSettingsDTO } from './dto/update-morning-brief-settings.dto';
import type { BriefSettings } from './schedule/brief-schedule';

/** How the audit log reads the settings: "On at 06:00 (Asia/Manila)". */
function settingsWords(settings: BriefSettings): string {
  return `${settings.enabled ? 'On' : 'Off'} at ${settings.sendTime} (${settings.timeZone})`;
}

/** The organization's morning brief switch, send time and time zone. */
@Injectable()
export class MorningBriefSettingsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventsService,
    private readonly generator: MorningBriefGenerator,
  ) {}

  get(): Promise<BriefSettings> {
    return this.generator.settingsFor(this.tenantPrisma.organizationId);
  }

  /** Takes effect at the scheduler's next tick, so a new send time counts today. */
  async update(patch: UpdateMorningBriefSettingsDTO, actor: AuditActor | null): Promise<BriefSettings> {
    const organizationId = this.tenantPrisma.organizationId;
    const current = await this.get();
    const next: BriefSettings = {
      enabled: patch.enabled ?? current.enabled,
      sendTime: patch.sendTime ?? current.sendTime,
      timeZone: patch.timeZone ?? current.timeZone,
    };
    if (settingsWords(next) === settingsWords(current)) return current;

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const organization = await tx.organization.findUnique({ where: { id: organizationId }, select: { name: true } });
      if (!organization) throw new NotFoundException('Organization not found');
      const saved = await tx.morningBriefSettings.upsert({
        where: { organizationId },
        create: { organizationId, ...next },
        update: next,
        select: { enabled: true, sendTime: true, timeZone: true },
      });
      await this.audit.record(tx, {
        organizationId,
        action: AuditAction.ORGANIZATION_UPDATED,
        actor,
        target: { type: AuditTargetType.ORGANIZATION, id: organizationId, label: organization.name },
        propertyId: null,
        before: { morningBrief: settingsWords(current) },
        after: { morningBrief: settingsWords(saved) },
      });
      return saved;
    });
  }
}
