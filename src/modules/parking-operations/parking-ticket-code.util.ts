import { randomInt } from 'node:crypto';

export const TICKET_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const TICKET_CODE_LENGTH = 8;

const TICKET_CODE_GROUP = 4;

export function generateTicketCode(): string {
  let code = '';
  for (let index = 0; index < TICKET_CODE_LENGTH; index += 1) {
    code += TICKET_CODE_ALPHABET[randomInt(TICKET_CODE_ALPHABET.length)];
  }
  return code;
}

export function normalizeTicketCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
  return normalized.length === TICKET_CODE_LENGTH ? normalized : null;
}

export function formatTicketCode(code: string): string {
  return `${code.slice(0, TICKET_CODE_GROUP)}-${code.slice(TICKET_CODE_GROUP)}`;
}
