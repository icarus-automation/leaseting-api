import { costOf, priceFor } from './ai-pricing.const';

describe('priceFor', () => {
  it('finds a model on the sheet', () => {
    expect(priceFor('deepseek', 'deepseek-chat')).toEqual({
      input: 0.28,
      output: 0.42,
      cachedInput: 0.028,
    });
  });

  it('returns null for a model nobody has priced', () => {
    expect(priceFor('openrouter', 'some/unlisted-model')).toBeNull();
  });
});

describe('costOf', () => {
  const price = { input: 1, output: 2, cachedInput: 0.1 };

  it('bills input and output at their own rates', () => {
    // 1M in at $1 + 0.5M out at $2 = $2.
    expect(costOf(price, { inputTokens: 1_000_000, outputTokens: 500_000, cachedInputTokens: 0 })).toBe(2);
  });

  it('treats cached tokens as a discount on input, not an extra charge', () => {
    // Half the input cached: 500k at $1 + 500k at $0.10 = $0.55.
    const cost = costOf(price, {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cachedInputTokens: 500_000,
    });
    expect(cost).toBe(0.55);
  });

  it('never bills more cache than there was input', () => {
    // A provider reporting cached > input must not produce a negative charge.
    const cost = costOf(price, {
      inputTokens: 1_000,
      outputTokens: 0,
      cachedInputTokens: 9_999_999,
    });
    expect(cost).toBeGreaterThanOrEqual(0);
    expect(cost).toBe(0.0001);
  });

  it('falls back to the full input rate when a model has no cache tier', () => {
    const noCache = { input: 1, output: 2 };
    expect(
      costOf(noCache, { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 1_000_000 }),
    ).toBe(1);
  });

  it('returns null for an unpriced model rather than a misleading zero', () => {
    expect(costOf(null, { inputTokens: 500, outputTokens: 500, cachedInputTokens: 0 })).toBeNull();
  });

  it('keeps a cheap router call from rounding away to nothing', () => {
    const cost = costOf(
      { input: 0.28, output: 0.42 },
      { inputTokens: 1_200, outputTokens: 40, cachedInputTokens: 0 },
    );
    expect(cost).toBeGreaterThan(0);
  });
});
