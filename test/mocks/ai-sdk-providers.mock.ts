/**
 * Stand-in for `@ai-sdk/deepseek` and `@ai-sdk/openai-compatible` under Jest.
 *
 * Both are ESM-only for the same reason as the `ai` package itself — see
 * ai-sdk.mock.ts. AiModelRegistry imports them at module scope, so they have
 * to resolve for any suite that reaches AiService.
 *
 * Each factory returns a function that echoes back its model id, which is all
 * the registry does with the result until a call is actually made.
 */

interface StubModel {
  modelId: string;
  provider: string;
  /** Proves the registry passed a key through rather than dropping it. */
  keyed: boolean;
}

export function createDeepSeek(options: { apiKey: string }): (modelId: string) => StubModel {
  return (modelId: string) => ({ modelId, provider: 'deepseek', keyed: Boolean(options.apiKey) });
}

export function createOpenAICompatible(options: {
  name: string;
  baseURL: string;
  apiKey?: string;
  headers?: Record<string, string>;
}): (modelId: string) => StubModel {
  return (modelId: string) => ({
    modelId,
    provider: options.name,
    keyed: Boolean(options.apiKey),
  });
}
