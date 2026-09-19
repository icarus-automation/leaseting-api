const AMOUNT = String.raw`(?:₱|php|p)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|m)?`;

const AT_LEAST = String.raw`(?:>=?|over|above|more than|greater than|at least|starting (?:at|from)|from)`;
const AT_MOST = String.raw`(?:<=?|under|below|less than|at most|up to|no more than)`;

export const MIN_AMOUNT_PATTERN = new RegExp(String.raw`\b${AT_LEAST}\s*${AMOUNT}\b`, 'i');
export const MAX_AMOUNT_PATTERN = new RegExp(String.raw`\b${AT_MOST}\s*${AMOUNT}\b`, 'i');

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
