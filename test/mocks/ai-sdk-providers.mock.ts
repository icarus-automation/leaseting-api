interface StubModel {
  modelId: string;
  provider: string;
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
