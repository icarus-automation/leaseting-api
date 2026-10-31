import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import {
  NoObjectGeneratedError,
  TypeValidationError,
  generateObject,
  generateText,
  streamText as generateTextStream,
} from 'ai';
import { z } from 'zod';

import { unwrapJson } from './ai-json.util';
import { AiModelRegistry, ResolvedModel } from './ai-model.registry';
import { AiUsageService } from './ai-usage.service';
import { AiOutcome, AiRole, ChatMessage } from './ai.types';

const TRANSPORT_RETRIES = 2;

const SHAPE_ATTEMPTS = 2;

const REPAIR_NUDGE =
  '\n\nYour previous reply could not be used: it was not valid JSON matching the required ' +
  'schema. Reply with the JSON object only — no prose before or after it, no markdown fence.';

const NOT_CONFIGURED = 'Kit is not configured on this server';
const UNREACHABLE = 'Kit could not be reached. Try again in a moment.';
const UNUSABLE = 'Kit could not put that together. Try rephrasing.';

export interface AiObjectRequest<T> {
  role: AiRole;
  organizationId: string;
  system: string;
  messages: ChatMessage[];
  schema: z.ZodType<T>;
  maxOutputTokens: number;
  timeoutMs: number;
  temperature?: number;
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
  abortSignal?: AbortSignal;
}

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly registry: AiModelRegistry,
    private readonly usage: AiUsageService,
  ) {}

  isConfigured(role: AiRole): boolean {
    return this.registry.isConfigured(role);
  }

  async object<T>(request: AiObjectRequest<T>): Promise<T> {
    const resolved = this.resolveOrThrow(request.role);
    const startedAt = Date.now();
    let lastError: unknown;

    for (let attempt = 1; attempt <= SHAPE_ATTEMPTS; attempt += 1) {
      try {
        const result = await generateObject({
          model: resolved.model,
          schema: request.schema,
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
        abortSignal: abortSignalFor(request),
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

  async streamText(request: AiTextRequest, onDelta: (delta: string) => void): Promise<string> {
    const resolved = this.resolveOrThrow(request.role);
    const startedAt = Date.now();

    try {
      let streamError: unknown;
      const result = generateTextStream({
        model: resolved.model,
        system: request.system,
        messages: request.messages,
        maxOutputTokens: request.maxOutputTokens,
        temperature: request.temperature,
        abortSignal: abortSignalFor(request),
        maxRetries: TRANSPORT_RETRIES,
        onError: ({ error }) => {
          streamError = error;
        },
      });

      for await (const delta of result.textStream) {
        if (delta) onDelta(delta);
      }
      // Rethrown as reported, so the catch below classifies the provider's own error.
      if (streamError) throw streamError as Error;

      const reply = (await result.text).trim();
      await this.record(request, resolved, {
        outcome: reply ? 'ok' : 'invalid',
        usage: await result.usage,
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

interface ProviderUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
}

function abortSignalFor(request: Pick<AiTextRequest, 'timeoutMs' | 'abortSignal'>): AbortSignal {
  return request.abortSignal
    ? AbortSignal.any([AbortSignal.timeout(request.timeoutMs), request.abortSignal])
    : AbortSignal.timeout(request.timeoutMs);
}

function classify(error: unknown): AiOutcome {
  if (NoObjectGeneratedError.isInstance(error) || TypeValidationError.isInstance(error)) {
    return 'invalid';
  }
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return 'timeout';
  }
  return 'error';
}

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
