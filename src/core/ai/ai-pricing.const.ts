/**
 * What each model costs, in USD per million tokens.
 *
 * Hand-maintained, and deliberately incomplete. Provider pricing changes
 * without warning, so an entry here is a claim that has to be re-checked
 * against the provider's own page — treat a figure older than a billing cycle
 * as a guess.
 *
 * A model that is missing is not free: {@link priceFor} returns null and the
 * call is still recorded with its real token counts, cost left NULL. That
 * distinction matters when reading the table back — "we did not know the
 * price" and "this cost nothing" are very different findings, and collapsing
 * them into a 0 would quietly under-report the bill.
 */
export interface ModelPrice {
  /** Per 1M input tokens, when the prompt was not served from cache. */
  input: number;
  /** Per 1M output tokens. */
  output: number;
  /** Per 1M input tokens served from the provider's prompt cache, when it has one. */
  cachedInput?: number;
}

const MILLION = 1_000_000;

/**
 * Keyed by `provider:modelId`, matching the spec strings in KIT_MODEL_*.
 *
 * DeepSeek's cache-hit rate is the number worth watching here: Kit's prompts
 * open with a long static catalog, so a warm cache moves the input line by an
 * order of magnitude.
 */
const PRICES: Readonly<Record<string, ModelPrice>> = {
  'deepseek:deepseek-chat': { input: 0.28, output: 0.42, cachedInput: 0.028 },
  'deepseek:deepseek-reasoner': { input: 0.28, output: 0.42, cachedInput: 0.028 },
};

/** The price sheet for a model, or null when we have not recorded one. */
export function priceFor(provider: string, modelId: string): ModelPrice | null {
  return PRICES[`${provider}:${modelId}`] ?? null;
}

export interface TokenCounts {
  inputTokens: number;
  outputTokens: number;
  /** Subset of inputTokens the provider billed at its cache rate. */
  cachedInputTokens: number;
}

/**
 * What one call cost, or null when the model has no price on file.
 *
 * Cached input is subtracted from the fresh input rather than added alongside
 * it: providers report it as a *portion* of the input total, so billing it
 * twice would overstate every cached call.
 */
export function costOf(price: ModelPrice | null, tokens: TokenCounts): number | null {
  if (!price) return null;

  const cached = Math.min(tokens.cachedInputTokens, tokens.inputTokens);
  const fresh = tokens.inputTokens - cached;
  const cachedRate = price.cachedInput ?? price.input;

  const total =
    (fresh * price.input + cached * cachedRate + tokens.outputTokens * price.output) / MILLION;

  // Six decimals matches the column; a router call rounds to zero otherwise.
  return Math.round(total * 1e6) / 1e6;
}
