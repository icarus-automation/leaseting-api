import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../database/prisma.service';
import { withTenantContext } from '../database/tenant-context';
import { costOf, priceFor } from './ai-pricing.const';
import { AiOutcome, AiRole } from './ai.types';

/** Long enough to be useful in a log, short enough not to become a transcript. */
const MAX_DETAIL = 300;

export interface UsageRecord {
  organizationId: string;
  role: AiRole;
  provider: string;
  modelId: string;
  outcome: AiOutcome;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  latencyMs: number;
  attempts: number;
  /** The decision reached, or the reason it failed. Never prompt or reply text. */
  detail?: string | null;
}

/**
 * Records what every model call cost and how it ended.
 *
 * A singleton taking the organization explicitly, for the same reason the rest
 * of Kit's background work is: document generation outlives the request that
 * started it, so there is no request-scoped tenant left to infer by the time
 * the model answers.
 *
 * Nothing here is allowed to fail a user's turn. A telemetry write that throws
 * would trade a working answer for an accounting row, which is never the right
 * trade — every failure is logged and swallowed.
 */
@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);

  /** Models seen without a price, warned about once each rather than per call. */
  private readonly unpriced = new Set<string>();

  constructor(private readonly prisma: PrismaService) {}

  async record(usage: UsageRecord): Promise<void> {
    const price = priceFor(usage.provider, usage.modelId);
    if (!price) this.warnOnce(usage.provider, usage.modelId);

    const costUsd = costOf(price, {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedInputTokens: usage.cachedInputTokens,
    });

    try {
      const client = withTenantContext(this.prisma, usage.organizationId);
      await client.kitAiCall.create({
        data: {
          organizationId: usage.organizationId,
          role: usage.role,
          provider: usage.provider,
          model: usage.modelId,
          outcome: usage.outcome,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedTokens: usage.cachedInputTokens,
          costUsd,
          latencyMs: usage.latencyMs,
          attempts: usage.attempts,
          detail: usage.detail ? usage.detail.slice(0, MAX_DETAIL) : null,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not record AI usage (${usage.role}/${usage.modelId}): ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private warnOnce(provider: string, modelId: string): void {
    const key = `${provider}:${modelId}`;
    if (this.unpriced.has(key)) return;
    this.unpriced.add(key);
    this.logger.warn(`No price on file for ${key} — usage is recorded with cost left NULL.`);
  }
}
