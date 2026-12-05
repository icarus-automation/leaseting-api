/**
 * The name to greet a user by: their first name, or the whole name when it is
 * a role or team account ("Leaseting Admin", "Front Desk"), where a first word
 * alone would read as a stranger ("Hey, Leaseting."). The staff client keeps
 * the same rule in src/app/shared/utils/greeting-name.util.ts, so Kit and the
 * Dashboard greet the same way.
 */

const ROLE_WORDS =
  /\b(?:admin|administrator|manager|management|staff|owner|supervisor|attendant|cashier|team|support|office|desk|reception|front|leasing|accounting|accounts|billing|finance|operations|ops|maintenance|security|guard|account|user|test|demo)\b/i;

/** A whole name longer than this is cut to its first word. */
const MAX_GREETING_CHARS = 32;

export function greetingName(name: string | null | undefined): string | null {
  const whole = (name ?? '').trim().replace(/\s+/g, ' ');
  if (!whole || whole.includes('@')) return null;
  const first = whole.split(' ')[0];
  if (ROLE_WORDS.test(whole) && whole.length <= MAX_GREETING_CHARS) return whole;
  return first;
}
