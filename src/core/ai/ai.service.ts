import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import {
  type ModelMessage,
  NoObjectGeneratedError,
  type StepResult,
  type StopCondition,
  type TextStreamPart,
  type ToolSet,
  TypeValidationError,
  generateObject,
  generateText,
  stepCountIs,
  streamText as generateTextStream,
} from 'ai';
import { z } from 'zod';

import { unwrapJson } from './ai-json.util';
import { repairToolCall } from './ai-tool-repair.util';
import { AiModelRegistry, ResolvedModel } from './ai-model.registry';
import { AiUsageService } from './ai-usage.service';
import { AiOutcome, AiRole, ChatMessage } from './ai.types';

const TRANSPORT_RETRIES = 2;

const SHAPE_ATTEMPTS = 2;

const REPAIR_NUDGE =
  '\n\nYour previous reply could not be used: it was not valid JSON matching the required ' +
  'schema. Reply with the JSON object only — no prose before or after it, no markdown fence.';

/**
 * Added for the one pass that recovers a tool loop that ended without a reply:
 * tools are off, so the model writes from what its lookups already returned.
 */
const FINAL_ANSWER_NUDGE =
  '\n\nYour lookups are done and their results are above. Write your reply to the user now, ' +
  'from those results only. Do not call a tool.';

const NOT_CONFIGURED = 'Kit is not configured on this server';
const UNREACHABLE = 'Kit could not be reached. Try again in a moment.';
const UNUSABLE = 'Kit could not put that together. Try rephrasing.';
const EMPTY = 'Kit came back empty. Try rephrasing.';

export interface AiObjectRequest<T> {
  role: AiRole;
  organizationId: string;
  system: string;
  messages: ChatMessage[];
  schema: z.ZodType<T>;
  /** Leave unset for Kit: thinking models spend output tokens on reasoning first, so a cap cuts replies off. */
  maxOutputTokens?: number;
  timeoutMs: number;
  temperature?: number;
  describe?: (value: T) => string;
}

export interface AiTextRequest {
  role: AiRole;
  organizationId: string;
  system: string;
  messages: ChatMessage[];
  /** Leave unset for Kit: thinking models spend output tokens on reasoning first, so a cap cuts replies off. */
  maxOutputTokens?: number;
  timeoutMs: number;
  temperature?: number;
  abortSignal?: AbortSignal;
}

/**
 * A reply written over several steps, calling read-only tools between them.
 * `timeoutMs` covers the whole loop, every step and tool call included.
 */
export interface AiToolLoopRequest extends AiTextRequest {
  tools: ToolSet;
  /** The most model calls the loop makes before it stops. */
  maxSteps: number;
  /**
   * Ends the loop after a step whose tool results meet it. The caller then
   * owns the reply: the result comes back with `stoppedEarly`, and no
   * recovery pass runs.
   */
  stopWhen?: StopCondition<ToolSet>;
  /** The system prompt for each step, rebuilt from what the tools found so far. */
  instructions?: () => string;
  /** What the turn's tool calls came to, for the usage log. */
  describe?: () => string;
  /**
   * Where the loop stands as it runs, for a progress line: a step starting,
   * a tool being called, or reply text starting in a step. Best effort: a
   * callback that throws is logged and never breaks the loop.
   */
  onStatus?: (status: AiLoopStatus) => void;
}

/** One moment of a tool loop. `step` counts from 0, the recovery pass included. */
export type AiLoopStatus =
  | { phase: 'thinking'; step: number }
  | { phase: 'tool'; toolName: string; input: unknown }
  | { phase: 'writing' };

export interface AiToolLoopResult {
  /** The reply, trimmed. Empty only when `stopWhen` ended the loop. */
  text: string;
  /** True when `stopWhen` ended the loop. */
  stoppedEarly: boolean;
}

interface LoopPass {
  text: string;
  steps: StepResult<ToolSet>[];
  usage: ProviderUsage;
  responseMessages: ModelMessage[];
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
          ...outputCap(request),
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
        ...outputCap(request),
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

      if (!reply) throw new ServiceUnavailableException(EMPTY);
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
        ...outputCap(request),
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

      if (!reply) throw new ServiceUnavailableException(EMPTY);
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
   * A reply that looks things up first: the model calls `tools` for up to
   * `maxSteps` steps, then writes, its text streamed through `onDelta`.
   *
   * Recovery stays inside the loop. A malformed tool call is repaired when
   * only its writing is off, and otherwise goes back to the model as a tool
   * error it corrects on the next step. A loop that ends without a reply (an
   * empty step, or every step spent on tool calls) gets one more pass with
   * tools off, so the model answers from what it found instead of failing.
   * One usage row covers the whole turn.
   */
  async streamToolLoop(
    request: AiToolLoopRequest,
    onDelta: (delta: string) => void,
  ): Promise<AiToolLoopResult> {
    const resolved = this.resolveOrThrow(request.role);
    const startedAt = Date.now();
    const abortSignal = abortSignalFor(request);
    const onChunk = request.onStatus ? this.statusReporter(request.onStatus) : undefined;
    let usage: ProviderUsage = {};
    let attempts = 0;

    try {
      const loop = await this.streamPass(resolved, request, request.messages, abortSignal, onDelta, 'tools', onChunk);
      usage = addUsage(usage, loop.usage);
      attempts += loop.steps.length;
      const stoppedEarly = request.stopWhen ? await request.stopWhen({ steps: loop.steps }) : false;

      let text = loop.text;
      if (!text && !stoppedEarly && !abortSignal.aborted) {
        this.logger.warn(`${request.role} tool loop ended without a reply after ${loop.steps.length} step(s); writing it with tools off`);
        const recovery = await this.streamPass(
          resolved,
          request,
          [...request.messages, ...withoutEmptyTail(loop.responseMessages)],
          abortSignal,
          onDelta,
          'answer',
          onChunk,
        );
        usage = addUsage(usage, recovery.usage);
        attempts += 1;
        text = recovery.text;
      }

      const empty = !text && !stoppedEarly;
      const tools = request.describe?.() ?? null;
      await this.record(request, resolved, {
        outcome: empty ? 'invalid' : 'ok',
        usage,
        latencyMs: Date.now() - startedAt,
        attempts,
        detail: empty ? ['empty reply', tools].filter(Boolean).join('; ') : tools,
      });

      if (empty) throw new ServiceUnavailableException(EMPTY);
      return { text, stoppedEarly };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      await this.record(request, resolved, {
        outcome: classify(error),
        usage,
        latencyMs: Date.now() - startedAt,
        attempts: Math.max(attempts, 1),
        detail: describeError(error),
      });
      throw this.toHttp(request.role, error);
    }
  }

  /**
   * One streamed generation. `tools` runs the loop; `answer` is the recovery
   * pass, which keeps the tools declared (the history holds their calls) but
   * may not call them.
   */
  private async streamPass(
    resolved: ResolvedModel,
    request: AiToolLoopRequest,
    messages: ModelMessage[],
    abortSignal: AbortSignal,
    onDelta: (delta: string) => void,
    mode: 'tools' | 'answer',
    onChunk?: (event: { chunk: TextStreamPart<ToolSet> }) => void,
  ): Promise<LoopPass> {
    let streamError: unknown;
    const instructions = (): string => request.instructions?.() ?? request.system;
    const result = generateTextStream({
      model: resolved.model,
      instructions: mode === 'tools' ? instructions() : instructions() + FINAL_ANSWER_NUDGE,
      messages,
      tools: request.tools,
      ...(onChunk ? { onChunk } : {}),
      ...(mode === 'tools'
        ? {
            stopWhen: [stepCountIs(request.maxSteps), ...(request.stopWhen ? [request.stopWhen] : [])],
            prepareStep: () => ({ instructions: instructions() }),
            repairToolCall,
          }
        : { toolChoice: 'none' as const }),
      ...outputCap(request),
      temperature: request.temperature,
      abortSignal,
      maxRetries: TRANSPORT_RETRIES,
      onError: ({ error }) => {
        streamError = error;
      },
    });

    for await (const delta of result.textStream) {
      if (delta) onDelta(delta);
    }
    // Rethrown as reported, so the caller classifies the provider's own error.
    if (streamError) throw streamError as Error;

    const [text, steps, usage, responseMessages] = await Promise.all([
      result.text,
      result.steps,
      result.totalUsage,
      result.responseMessages,
    ]);
    return { text: text.trim(), steps, usage, responseMessages };
  }

  /**
   * Turns the stream's chunks into loop statuses: each step's start, each tool
   * call with its input, and the first reply text of a step. Shared by the loop
   * and its recovery pass, so steps keep counting across both.
   */
  private statusReporter(onStatus: (status: AiLoopStatus) => void): (event: { chunk: TextStreamPart<ToolSet> }) => void {
    let step = -1;
    let writing = false;
    const report = (status: AiLoopStatus): void => {
      try {
        onStatus(status);
      } catch (error) {
        this.logger.warn(`Tool loop status could not be reported: ${describeError(error)}`);
      }
    };
    return ({ chunk }) => {
      switch (chunk.type) {
        case 'start-step':
          step += 1;
          writing = false;
          report({ phase: 'thinking', step });
          return;
        case 'tool-call':
          report({ phase: 'tool', toolName: chunk.toolName, input: chunk.input });
          return;
        case 'text-delta':
          if (writing || !chunk.text.trim()) return;
          writing = true;
          report({ phase: 'writing' });
          return;
        default:
          return;
      }
    };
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
      cachedInputTokens: cachedTokensOf(result.usage),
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
  /** As the object API reports it. */
  cachedInputTokens?: number;
  /** As the text API reports it. */
  inputTokenDetails?: { cacheReadTokens?: number };
}

/** The request's output cap, or nothing: Kit's calls leave it to the provider's default. */
function outputCap(request: { maxOutputTokens?: number }): { maxOutputTokens?: number } {
  return request.maxOutputTokens === undefined ? {} : { maxOutputTokens: request.maxOutputTokens };
}

function cachedTokensOf(usage: ProviderUsage | undefined): number {
  return usage?.inputTokenDetails?.cacheReadTokens ?? usage?.cachedInputTokens ?? 0;
}

function addUsage(total: ProviderUsage, more: ProviderUsage): ProviderUsage {
  return {
    inputTokens: (total.inputTokens ?? 0) + (more.inputTokens ?? 0),
    outputTokens: (total.outputTokens ?? 0) + (more.outputTokens ?? 0),
    cachedInputTokens: cachedTokensOf(total) + cachedTokensOf(more),
  };
}

/**
 * The loop's messages without a trailing assistant turn that said nothing and
 * called nothing, which some providers refuse to continue from.
 */
function withoutEmptyTail(messages: readonly ModelMessage[]): ModelMessage[] {
  const kept = [...messages];
  while (kept.length > 0 && isEmptyAssistant(kept[kept.length - 1])) kept.pop();
  return kept;
}

function isEmptyAssistant(message: ModelMessage): boolean {
  if (message.role !== 'assistant') return false;
  if (typeof message.content === 'string') return message.content.trim() === '';
  return message.content.every((part) => part.type !== 'tool-call' && (part.type !== 'text' || part.text.trim() === ''));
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
