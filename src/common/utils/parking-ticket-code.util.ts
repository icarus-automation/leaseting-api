import { randomInt } from 'node:crypto';

/**
 * The code printed on a parking stub, under its QR.
 *
 * A guard types this back when the QR will not scan — a creased stub, a dead
 * scanner — so the alphabet leaves out every glyph that reads as another one on
 * 58 mm thermal paper: no `0`/`O`, no `1`/`I`/`L`. Eight characters out of 31
 * is ~10^12 codes, which is far past what one organization's gate will ever
 * hold open at once.
 */
export const TICKET_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const TICKET_CODE_LENGTH = 8;

/** Where the printed form breaks, purely so a guard can read it aloud. */
const TICKET_CODE_GROUP = 4;

export function generateTicketCode(): string {
  let code = '';
  for (let index = 0; index < TICKET_CODE_LENGTH; index += 1) {
    code += TICKET_CODE_ALPHABET[randomInt(TICKET_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * What a scanner or a guard's typing turns into before it hits the database.
 *
 * The QR carries the bare code, but a keyboard-wedge scanner can append
 * whitespace and a guard copies the dash off the stub, so both are stripped and
 * the result is upper-cased. Returns null when nothing usable is left, which is
 * the caller's cue to answer "no such stub" rather than run a wildcard query.
 */
export function normalizeTicketCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
  return normalized.length === TICKET_CODE_LENGTH ? normalized : null;
}

/** `A3KD-9MPQ`. Printing only — never stored, never looked up by. */
export function formatTicketCode(code: string): string {
  return `${code.slice(0, TICKET_CODE_GROUP)}-${code.slice(TICKET_CODE_GROUP)}`;
}
