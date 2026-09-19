import {
  TICKET_CODE_ALPHABET,
  TICKET_CODE_LENGTH,
  formatTicketCode,
  generateTicketCode,
  normalizeTicketCode,
} from './parking-ticket-code.util';

describe('parking ticket codes', () => {
  it('generates codes of the printed length from the unambiguous alphabet', () => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const code = generateTicketCode();
      expect(code).toHaveLength(TICKET_CODE_LENGTH);
      expect([...code].every((char) => TICKET_CODE_ALPHABET.includes(char))).toBe(true);
    }
  });

  it('leaves out the glyphs that read as each other on thermal paper', () => {
    for (const ambiguous of ['0', 'O', '1', 'I', 'L']) {
      expect(TICKET_CODE_ALPHABET).not.toContain(ambiguous);
    }
  });

  it('accepts what a wedge scanner and a guard actually send', () => {
    expect(normalizeTicketCode('a3kd9mpq')).toBe('A3KD9MPQ');
    expect(normalizeTicketCode('A3KD-9MPQ')).toBe('A3KD9MPQ');
    expect(normalizeTicketCode('  A3KD 9MPQ\r\n')).toBe('A3KD9MPQ');
  });

  it('rejects anything that is not a whole code', () => {
    expect(normalizeTicketCode('')).toBeNull();
    expect(normalizeTicketCode(null)).toBeNull();
    expect(normalizeTicketCode('A3KD')).toBeNull();
    expect(normalizeTicketCode('A3KD9MPQZZ')).toBeNull();
  });

  it('prints in two readable groups', () => {
    expect(formatTicketCode('A3KD9MPQ')).toBe('A3KD-9MPQ');
  });
});
