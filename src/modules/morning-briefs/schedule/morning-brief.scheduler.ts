import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { PrismaService } from '../../../core/database/prisma.service';
import { MorningBriefGenerator, SCHEDULED_MODEL_TIMEOUT_MS } from '../brief/morning-brief-generator.service';
import { briefDue, localDay } from './brief-schedule';

/**
 * Every 15 minutes: writes today's brief for each organization whose local
 * send time has passed, and rewrites any brief whose facts moved since. A send
 * time changed during the day takes effect at the next tick.
 */
@Injectable()
export class MorningBriefScheduler {
  private readonly logger = new Logger(MorningBriefScheduler.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly generator: MorningBriefGenerator,
  ) {}

  @Cron('0 */15 * * * *')
  async handleTick(): Promise<void> {
    await this.runDueOrganizations(new Date());
  }

  /** Returns how many organizations had their briefs brought up to date. */
  async runDueOrganizations(now: Date): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const organizations = await this.prisma.organization.findMany({ select: { id: true } });
      let ran = 0;
      for (const organization of organizations) {
        if (await this.runOrganization(organization.id, now)) ran += 1;
      }
      return ran;
    } catch (error) {
      this.logger.error('Morning briefs could not list organizations', error instanceof Error ? error.stack : String(error));
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async runOrganization(organizationId: string, now: Date): Promise<boolean> {
    try {
      const settings = await this.generator.settingsFor(organizationId);
      const { due, clock } = briefDue(settings, now);
      if (!due) return false;
      await this.generator.syncBriefs(
        organizationId,
        { today: localDay(clock), now, timeZone: settings.timeZone },
        { createMissing: true, modelTimeoutMs: SCHEDULED_MODEL_TIMEOUT_MS },
      );
      return true;
    } catch (error) {
      this.logger.error(
        `Morning briefs failed for organization ${organizationId}`,
        error instanceof Error ? error.stack : String(error),
      );
      return false;
    }
  }
}
