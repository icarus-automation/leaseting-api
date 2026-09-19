export interface ModelPrice {
  input: number;
  output: number;
  cachedInput?: number;
}

const MILLION = 1_000_000;

const PRICES: Readonly<Record<string, ModelPrice>> = {
  'deepseek:deepseek-chat': { input: 0.28, output: 0.42, cachedInput: 0.028 },
  'deepseek:deepseek-reasoner': { input: 0.28, output: 0.42, cachedInput: 0.028 },
};

export function priceFor(provider: string, modelId: string): ModelPrice | null {
  return PRICES[`${provider}:${modelId}`] ?? null;
}

export interface TokenCounts {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

export function costOf(price: ModelPrice | null, tokens: TokenCounts): number | null {
  if (!price) return null;

  const cached = Math.min(tokens.cachedInputTokens, tokens.inputTokens);
  const fresh = tokens.inputTokens - cached;
  const cachedRate = price.cachedInput ?? price.input;

  const total =
    (fresh * price.input + cached * cachedRate + tokens.outputTokens * price.output) / MILLION;

  return Math.round(total * 1e6) / 1e6;
}
