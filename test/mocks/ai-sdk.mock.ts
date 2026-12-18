/**
 * Stand-in for the `ai` package under Jest.
 *
 * The SDK ships ESM only. Node 20.19+ loads it from our CommonJS build via
 * require(esm), but Jest's module registry does not implement that, so any
 * suite that transitively reaches AiService fails to parse before a single
 * assertion runs — including suites that never touch a model.
 *
 * Mapped in package.json alongside the nestjs-better-auth mock. Nothing in the
 * unit suite calls a provider, so the shape here only has to be enough for the
 * import to resolve and for error classification to be exercisable.
 */

/** Matches the SDK's own tagged-error convention: a static instance check. */
export class NoObjectGeneratedError extends Error {
  readonly text?: string;
  readonly usage?: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number };

  constructor(options: {
    message?: string;
    text?: string;
    usage?: { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number };
  } = {}) {
    super(options.message ?? 'No object generated');
    this.name = 'AI_NoObjectGeneratedError';
    this.text = options.text;
    this.usage = options.usage;
  }

  static isInstance(error: unknown): error is NoObjectGeneratedError {
    return error instanceof NoObjectGeneratedError;
  }
}

export class TypeValidationError extends Error {
  constructor(message = 'Type validation failed') {
    super(message);
    this.name = 'AI_TypeValidationError';
  }

  static isInstance(error: unknown): error is TypeValidationError {
    return error instanceof TypeValidationError;
  }
}

export class APICallError extends Error {
  static isInstance(error: unknown): error is APICallError {
    return error instanceof APICallError;
  }
}

export class NoSuchToolError extends Error {
  constructor(message = 'No such tool') {
    super(message);
    this.name = 'AI_NoSuchToolError';
  }

  static isInstance(error: unknown): error is NoSuchToolError {
    return error instanceof NoSuchToolError;
  }
}

export class InvalidToolInputError extends Error {
  constructor(message = 'Invalid tool input') {
    super(message);
    this.name = 'AI_InvalidToolInputError';
  }

  static isInstance(error: unknown): error is InvalidToolInputError {
    return error instanceof InvalidToolInputError;
  }
}

export const generateObject = jest.fn();
export const generateText = jest.fn();
export const streamText = jest.fn();
/** A stop condition the tests can read back: the step budget it stands for. */
export const stepCountIs = jest.fn((stepCount: number) => ({ stepCount }));

/** Tools are plain definitions, so suites can call their `execute` directly. */
export function tool<T>(definition: T): T {
  return definition;
}

export type LanguageModel = unknown;
export type ToolSet = Record<string, unknown>;
