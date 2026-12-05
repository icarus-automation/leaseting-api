import { Injectable, Logger } from '@nestjs/common';
import { MorningBrief, MorningBriefWriter, Prisma } from '@prisma/client';

import { AiService } from '../../../core/ai/ai.service';
import { PrismaService } from '../../../core/database/prisma.service';
import { TenantClient, withTenantContext } from '../../../core/database/tenant-context';
import { AttentionClock, loadAttention } from '../attention/attention.query';
import type { PropertyAttention } from '../attention/attention.types';
import { BriefSettings, settingsOrDefault } from '../schedule/brief-schedule';
import {
  MorningBriefContent,
  attentionFingerprint,
  departedItems,
  readContent,
} from './brief-content';
import { BRIEF_WORDING_PROMPT, BriefWording, applyWording, briefFacts, briefWordingSchema } from './brief-wording';
import { describeResolutions } from './resolutions';

/** The scheduled run can wait on the model; a page load should not wait long. */
export const SCHEDULED_MODEL_TIMEOUT_MS = 30_000;
export const INTERACTIVE_MODEL_TIMEOUT_MS = 12_000;

/** A refresh asked for again within this window returns the brief just written. */
const REFRESH_COOLDOWN_MS = 30_000;

export interface SyncOptions {
  /** Limit to these properties. Archived ones are always skipped. */
  propertyIds?: readonly string[];
  /** Write a brief for a property that has none today. Otherwise only today's briefs are kept current. */
  createMissing: boolean;
  /** Write again even when nothing changed: the refresh action. */
  force?: boolean;
  modelTimeoutMs: number;
}

/**
 * Writes and refreshes morning briefs for one organization. Runs outside a
 * request, so it takes the organization and sets its RLS context itself; the
 * scheduler and the request service both go through here.
 */
@Injectable()
export class MorningBriefGenerator {
  private readonly logger = new Logger(MorningBriefGenerator.name);
  /** One write per property and day at a time; a second caller waits for the first. */
  private readonly writing = new Map<string, Promise<MorningBrief>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
  ) {}

  async settingsFor(organizationId: string): Promise<BriefSettings> {
    const row = await withTenantContext(this.prisma, organizationId).morningBriefSettings.findUnique({
      where: { organizationId },
      select: { enabled: true, sendTime: true, timeZone: true },
    });
    return settingsOrDefault(row);
  }

  /**
   * Today's briefs, each checked against the live attention query and written
   * again when a fact on it changed. Sorted by property name.
   */
  async syncBriefs(organizationId: string, clock: AttentionClock, options: SyncOptions): Promise<MorningBrief[]> {
    const db = withTenantContext(this.prisma, organizationId);
    const properties = await db.property.findMany({
      where: { isArchived: false, ...(options.propertyIds && { id: { in: [...options.propertyIds] } }) },
      select: { id: true, name: true, mode: true },
      orderBy: { name: 'asc' },
    });
    const existing = new Map(
      (
        await db.morningBrief.findMany({
          where: { propertyId: { in: properties.map((property) => property.id) }, briefDate: clock.today },
        })
      ).map((brief) => [brief.propertyId, brief]),
    );

    const targets = options.createMissing ? properties : properties.filter((property) => existing.has(property.id));
    const attention = await loadAttention(db, targets, clock);
    const briefs: MorningBrief[] = [];
    for (const report of attention) {
      const current = existing.get(report.propertyId) ?? null;
      const fingerprint = attentionFingerprint(report);
      if (current && !this.needsWrite(current, fingerprint, options.force, clock.now)) {
        briefs.push(current);
        continue;
      }
      briefs.push(
        await this.writeOnce(`${report.propertyId}:${report.date}`, () =>
          this.write(db, organizationId, report, current, fingerprint, clock, options.modelTimeoutMs),
        ),
      );
    }
    return briefs;
  }

  private needsWrite(current: MorningBrief, fingerprint: string, force: boolean | undefined, now: Date): boolean {
    if (current.fingerprint !== fingerprint) return true;
    return Boolean(force) && now.getTime() - current.generatedAt.getTime() > REFRESH_COOLDOWN_MS;
  }

  private writeOnce(key: string, write: () => Promise<MorningBrief>): Promise<MorningBrief> {
    const pending = this.writing.get(key);
    if (pending) return pending;
    const started = write().finally(() => this.writing.delete(key));
    this.writing.set(key, started);
    return started;
  }

  private async write(
    db: TenantClient,
    organizationId: string,
    report: PropertyAttention,
    current: MorningBrief | null,
    fingerprint: string,
    clock: AttentionClock,
    modelTimeoutMs: number,
  ): Promise<MorningBrief> {
    const previous = current
      ? { content: readContent(current.content), sameDay: true }
      : await this.previousBrief(db, report.propertyId, clock.today);
    const [resolved, wording] = await Promise.all([
      describeResolutions(db, departedItems(previous, new Set(report.keys))),
      this.kitWording(organizationId, report, modelTimeoutMs),
    ]);
    const applied = applyWording(report, wording);
    const content: MorningBriefContent = {
      propertyName: report.propertyName,
      counts: report.counts,
      items: applied.items,
      overflow: applied.overflow,
      resolved,
    };
    const data = {
      headline: applied.headline,
      content: content as unknown as Prisma.InputJsonObject,
      fingerprint,
      writer: applied.usedKit ? MorningBriefWriter.KIT : MorningBriefWriter.TEMPLATE,
      generatedAt: clock.now,
    };

    try {
      return await db.morningBrief.upsert({
        where: { propertyId_briefDate: { propertyId: report.propertyId, briefDate: clock.today } },
        create: { ...data, organizationId, propertyId: report.propertyId, briefDate: clock.today },
        update: data,
      });
    } catch (error) {
      // Another server wrote the same brief first: keep theirs.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return db.morningBrief.findUniqueOrThrow({
          where: { propertyId_briefDate: { propertyId: report.propertyId, briefDate: clock.today } },
        });
      }
      throw error;
    }
  }

  /** Kit's sentences, or null when the call fails or there is nothing to word. */
  private async kitWording(
    organizationId: string,
    report: PropertyAttention,
    timeoutMs: number,
  ): Promise<BriefWording | null> {
    if (report.items.length === 0) return null;
    const wording = await this.ai.optionalObject({
      role: 'flavor',
      organizationId,
      system: BRIEF_WORDING_PROMPT,
      messages: [{ role: 'user', content: briefFacts(report) }],
      schema: briefWordingSchema,
      maxOutputTokens: 1_500,
      timeoutMs,
      temperature: 0.3,
      describe: () => `morning brief, ${report.items.length} item(s)`,
    });
    if (!wording) {
      this.logger.warn(`Morning brief for property ${report.propertyId} fell back to template wording`);
    }
    return wording;
  }

  /** The last brief before today, so today's can say what was resolved since. */
  private async previousBrief(
    db: TenantClient,
    propertyId: string,
    today: Date,
  ): Promise<{ content: MorningBriefContent; sameDay: boolean } | null> {
    const brief = await db.morningBrief.findFirst({
      where: { propertyId, briefDate: { lt: today } },
      orderBy: { briefDate: 'desc' },
      select: { content: true },
    });
    return brief ? { content: readContent(brief.content), sameDay: false } : null;
  }
}
