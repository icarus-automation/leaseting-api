import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import {
  NoObjectGeneratedError,
  TypeValidationError,
  generateObject,
  generateText,
} from 'ai';
import { z } from 'zod';

import { unwrapJson } from './ai-json.util';
import { AiModelRegistry, ResolvedModel } from './ai-model.registry';
import { AiUsageService } from './ai-usage.service';
import { AiOutcome, AiRole, ChatMessage } from './ai.types';

/**
 * Transient failures the provider itself reports — 429s, 5xx, dropped sockets
 * — retried inside a single attempt with the SDK's own backoff.
 */
const TRANSPORT_RETRIES = 2;

/**
 * Attempts at getting a *usable shape* back. Separate from the above because
 * it is a different failure: the provider answered fine, the model just did
 * not answer in the form the caller can use. Retrying that needs a new
 * completion and a nudge, not a backoff.
 *
 * Two, not more. A model that has produced junk twice against a schema it was
 * shown in full is not going to produce gold on the third pass, and the user
 * is waiting.
 */
const SHAPE_ATTEMPTS = 2;

const REPAIR_NUDGE =
  '\n\nYour previous reply could not be used: it was not valid JSON matching the required ' +
  'schema. Reply with the JSON object only — no prose before or after it, no markdown fence.';

const NOT_CONFIGURED = 'Kit is not configured on this server';
const UNREACHABLE = 'Kit could not be reached. Try again in a moment.';
const UNUSABLE = 'Kit could not put that together. Try rephrasing.';

export interface AiObjectRequest<T> {
  role: AiRole;
  /** Who the call is billed to. Every Kit call belongs to exactly one org. */
  organizationId: string;
  system: string;
  messages: ChatMessage[];
  schema: z.ZodType<T>;
  maxOutputTokens: number;
  /** Per attempt, not per request — each retry gets a fresh budget. */
  timeoutMs: number;
  temperature?: number;
  /**
   * A one-line summary of what came back, stored on the usage row. Kept as a
   * callback so this service never has to know what a dataset or a document
   * spec is — it records whatever the caller considers the decision.
   */
  describe?: (value: T) => string;
}

export interface AiTextRequest {
  role: AiRole;
  organizationId: string;
  system: string;
  messages: ChatMessage[];
  maxOutputTokens: number;
  timeoutMs: number;
  temperature?: number;
}

/**
 * Every model call in the system goes through here.
 *
 * Before this there were three hand-rolled fetch blocks with three copies of
 * the same error handling, no retries at all, and no record of what anything
 * cost — so a single 429 surfaced to a user as "Kit could not be reached", and
 * a wrong answer was unattributable the moment the request ended.
 *
 * The provider is a string in the environment (see {@link AiModelRegistry}),
 * so nothing downstream of this file names a vendor.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly registry: AiModelRegistry,
    private readonly usage: AiUsageService,
  ) {}

  /** Whether the model behind a role has a key. Callers gate features on this. */
  isConfigured(role: AiRole): boolean {
    return this.registry.isConfigured(role);
  }

  /**
   * A reply parsed into a known shape.
   *
   * Throws rather than returning null: every caller is building something a
   * user is waiting on, so a failure has to surface as a message they can act
   * on rather than as a silently empty result that reads like an answer.
   */
  async object<T>(request: AiObjectRequest<T>): Promise<T> {
    const resolved = this.resolveOrThrow(request.role);
    const startedAt = Date.now();
    let lastError: unknown;

    for (let attempt = 1; attempt <= SHAPE_ATTEMPTS; attempt += 1) {
      try {
        const result = await generateObject({
          model: resolved.model,
          schema: request.schema,
          // The schema itself is injected by the provider adapter; the nudge
          // only goes on once the model has already ignored it.
          system: attempt === 1 ? request.system : request.system + REPAIR_NUDGE,
          messages: request.messages,
          maxOutputTokens: request.maxOutputTokens,
          temperature: request.temperature,
          abortSignal: AbortSignal.timeout(request.timeoutMs),
          maxRetries: TRANSPORT_RETRIES,
          experimental_repairText: ({ text }) => Promise.resolve(unwrapJson(text)),
        });

        await this.record(request, resolved, {
          outcome: 'ok',
          usage: result.usage,
          latencyMs: Date.now() - startedAt,
          attempts: attempt,
          detail: request.describe?.(result.object),
        });
        return result.object;
      } catch (error) {
        lastError = error;
        const outcome = classify(error);

        // A transport failure has already been retried by the SDK and will not
        // improve by being asked again; only a bad shape is worth another pass.
        if (outcome !== 'invalid' || attempt === SHAPE_ATTEMPTS) {
          await this.record(request, resolved, {
            outcome,
            usage: usageOf(error),
            latencyMs: Date.now() - startedAt,
            attempts: attempt,
            detail: describeError(error),
          });
          break;
        }

        this.logger.warn(
          `${request.role} returned an unusable shape on attempt ${attempt}: ${describeError(error)}`,
        );
      }
    }

    throw this.toHttp(request.role, lastError);
  }

  /** A conversational reply, as plain text. */
  async text(request: AiTextRequest): Promise<string> {
    const resolved = this.resolveOrThrow(request.role);
    const startedAt = Date.now();

    try {
      const result = await generateText({
        model: resolved.model,
        system: request.system,
        messages: request.messages,
        maxOutputTokens: request.maxOutputTokens,
        temperature: request.temperature,
        abortSignal: AbortSignal.timeout(request.timeoutMs),
        maxRetries: TRANSPORT_RETRIES,
      });

      const reply = result.text.trim();
      await this.record(request, resolved, {
        outcome: reply ? 'ok' : 'invalid',
        usage: result.usage,
        latencyMs: Date.now() - startedAt,
        attempts: 1,
        detail: reply ? null : 'empty reply',
      });

      if (!reply) throw new ServiceUnavailableException('Kit came back empty. Try rephrasing.');
      return reply;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      await this.record(request, resolved, {
        outcome: classify(error),
        usage: usageOf(error),
        latencyMs: Date.now() - startedAt,
        attempts: 1,
        detail: describeError(error),
      });
      throw this.toHttp(request.role, error);
    }
  }

  /**
   * Like {@link object} but resolves to null on any failure.
   *
   * For the one caller where the output is decorative — the commentary line
   * under a dashboard event, which the card renders complete without.
   */
  async optionalObject<T>(request: AiObjectRequest<T>): Promise<T | null> {
    if (!this.isConfigured(request.role)) return null;
    try {
      return await this.object(request);
    } catch (error) {
      this.logger.warn(`${request.role} call failed: ${describeError(error)}`);
      return null;
    }
  }

  private resolveOrThrow(role: AiRole): ResolvedModel {
    try {
      return this.registry.resolve(role);
    } catch {
      throw new ServiceUnavailableException(NOT_CONFIGURED);
    }
  }

  private record(
    request: { role: AiRole; organizationId: string },
    resolved: ResolvedModel,
    result: {
      outcome: AiOutcome;
      usage: ProviderUsage | undefined;
      latencyMs: number;
      attempts: number;
      detail?: string | null;
    },
  ): Promise<void> {
    return this.usage.record({
      organizationId: request.organizationId,
      role: request.role,
      provider: resolved.provider,
      modelId: resolved.modelId,
      outcome: result.outcome,
      inputTokens: result.usage?.inputTokens ?? 0,
      outputTokens: result.usage?.outputTokens ?? 0,
      cachedInputTokens: result.usage?.cachedInputTokens ?? 0,
      latencyMs: result.latencyMs,
      attempts: result.attempts,
      detail: result.detail,
    });
  }

  private toHttp(role: AiRole, error: unknown): ServiceUnavailableException {
    const outcome = classify(error);
    this.logger.warn(`${role} call failed (${outcome}): ${describeError(error)}`);
    return new ServiceUnavailableException(outcome === 'invalid' ? UNUSABLE : UNREACHABLE);
  }
}

/** The subset of the SDK's usage object this code depends on. */
interface ProviderUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
}

function classify(error: unknown): AiOutcome {
  if (NoObjectGeneratedError.isInstance(error) || TypeValidationError.isInstance(error)) {
    return 'invalid';
  }
  // AbortSignal.timeout() surfaces as TimeoutError; an aborted fetch as AbortError.
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return 'timeout';
  }
  return 'error';
}

/**
 * Tokens are still billed for a completion that failed validation, so the SDK
 * attaches them to the error. Reading them back keeps a run of bad shapes
 * visible in the cost table instead of free.
 */
function usageOf(error: unknown): ProviderUsage | undefined {
  return NoObjectGeneratedError.isInstance(error) ? error.usage : undefined;
}

function describeError(error: unknown): string {
  if (NoObjectGeneratedError.isInstance(error)) {
    const text = error.text ? ` — got: ${error.text.slice(0, 120)}` : '';
    return `no usable object${text}`;
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
