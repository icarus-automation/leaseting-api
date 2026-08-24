/**
 * Peso figures as people type them into a search box.
 *
 * "1,000", "₱1000", "1k", "1.5k", "P 2,500.50" all mean a number, and a filter
 * bar that only understood one of them would send every other phrasing to a
 * model call that costs money to answer badly.
 */
const AMOUNT = String.raw`(?:₱|php|p)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|m)?`;

/** Words that put a floor under a figure. */
const AT_LEAST = String.raw`(?:>=?|over|above|more than|greater than|at least|starting (?:at|from)|from)`;
/** Words that put a ceiling on one. */
const AT_MOST = String.raw`(?:<=?|under|below|less than|at most|up to|no more than)`;

export const MIN_AMOUNT_PATTERN = new RegExp(String.raw`\b${AT_LEAST}\s*${AMOUNT}\b`, 'i');
export const MAX_AMOUNT_PATTERN = new RegExp(String.raw`\b${AT_MOST}\s*${AMOUNT}\b`, 'i');

/**
 * The captured figure as a number, with the k/m suffix applied.
 *
 * Returns null rather than NaN on anything unreadable so a caller can fall
 * through to the model instead of filtering on a number nobody asked for.
 */
export function readAmount(match: RegExpMatchArray): number | null {
  const digits = match[1]?.replace(/,/g, '');
  if (!digits) return null;

  const value = Number(digits);
  if (!Number.isFinite(value)) return null;

  const suffix = match[2]?.toLowerCase();
  if (suffix === 'k') return value * 1_000;
  if (suffix === 'm') return value * 1_000_000;
  return value;
}
