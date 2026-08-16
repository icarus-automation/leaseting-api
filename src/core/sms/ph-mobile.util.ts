/**
 * Normalizes a PH mobile number to the 63XXXXXXXXXX form Semaphore expects.
 * Accepts "0917 123 4567", "+639171234567", "639171234567". Returns null for
 * anything that isn't a PH mobile (landlines, short/foreign numbers).
 */
export function normalizePhMobile(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, '').replace(/^\+/, '');
  if (/^09\d{9}$/.test(digits)) return `63${digits.slice(1)}`;
  if (/^639\d{9}$/.test(digits)) return digits;
  return null;
}
