import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';

import { MorningBriefGenerator, SCHEDULED_MODEL_TIMEOUT_MS } from '../brief/morning-brief-generator.service';
import { briefDue, localDay } from './brief-schedule';

/** Lets the changes made together, such as one payment after another, settle into one check. */
export const REFRESH_SETTLE_MS = 5_000;

/** The least time between two checks of one organization: a brief that changed is worded by Kit again. */
export const REFRESH_MIN_GAP_MS = 2 * 60_000;

/**
 * Brings today's briefs up to date after a record on them may have changed, beside the request
 * that changed it. The Dashboard reads stored briefs, so this and the scheduler keep them true.
 */
@Injectable()
export class MorningBriefRefresher implements OnModuleDestroy {
  private readonly logger = new Logger(MorningBriefRefresher.name);
  private readonly waiting = new Map<string, NodeJS.Timeout>();
  private readonly lastStarted = new Map<string, number>();

  constructor(private readonly generator: MorningBriefGenerator) {}

  /** Asks for a check of the organization's briefs. A check already waiting covers this change too. */
  recordsChanged(organizationId: string): void {
    if (this.waiting.has(organizationId)) return;

    const nextAllowed = (this.lastStarted.get(organizationId) ?? 0) + REFRESH_MIN_GAP_MS;
    const delay = Math.max(REFRESH_SETTLE_MS, nextAllowed - Date.now());
    const timer = setTimeout(() => void this.refresh(organizationId), delay);
    timer.unref();
    this.waiting.set(organizationId, timer);
  }

  onModuleDestroy(): void {
    for (const timer of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
  }

  private async refresh(organizationId: string): Promise<void> {
    // Cleared first, so a change made while this runs gets a check of its own.
    this.waiting.delete(organizationId);
    this.lastStarted.set(organizationId, Date.now());
    try {
      const settings = await this.generator.settingsFor(organizationId);
      if (!settings.enabled) return;
      const now = new Date();
      await this.generator.syncBriefs(
        organizationId,
        { today: localDay(briefDue(settings, now).clock), now, timeZone: settings.timeZone },
        { createMissing: false, modelTimeoutMs: SCHEDULED_MODEL_TIMEOUT_MS },
      );
    } catch (error) {
      this.logger.error(
        `Morning briefs could not be refreshed for organization ${organizationId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
