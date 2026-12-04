import { detectExplicitFormat, parseDocumentCommand, requestsFile, toFileStem } from './document-command.util';

describe('document-command.util', () => {
  it.each(['Make that a PDF', 'A PDF please', 'Export overdue bills to Excel', 'Give me a version I can download'])(
    'recognizes the file request in %p',
    (instruction) => expect(requestsFile(instruction)).toBe(true),
  );

  it.each(['Write a notice to tenants about water interruption', 'Draft a letter about the PDF form'])(
    'keeps %p as text',
    (instruction) => expect(requestsFile(instruction)).toBe(false),
  );

  describe('parseDocumentCommand', () => {
    it('ignores ordinary chat', () => {
      expect(parseDocumentCommand('How do I record a partial payment?')).toBeNull();
    });

    it('does not fire on a mention of the word mid-sentence', () => {
      expect(parseDocumentCommand('can you /document later')).toBeNull();
    });

    it('strips the trigger and keeps the instruction', () => {
      expect(parseDocumentCommand('/document a late-rent notice for unit 4B')).toEqual({
        instruction: 'a late-rent notice for unit 4B',
        explicitFormat: null,
      });
    });

    it('accepts a colon and odd casing', () => {
      expect(parseDocumentCommand('  /Document:   a move-out checklist ')?.instruction).toBe(
        'a move-out checklist',
      );
    });

    it('reports an empty instruction rather than guessing', () => {
      expect(parseDocumentCommand('/document')).toEqual({ instruction: '', explicitFormat: null });
    });

    it('does not match a longer word starting with the trigger', () => {
      expect(parseDocumentCommand('/documentation for the api')).toBeNull();
    });
  });

  describe('detectExplicitFormat', () => {
    it.each([
      ['make a pdf of the late tenants', 'PDF'],
      ['create an excel of the rent roll', 'XLSX'],
      ['export this as xlsx', 'XLSX'],
      ['give me a spreadsheet', 'XLSX'],
      ['a spread sheet please', 'XLSX'],
      ['create Sheets for June collections', 'XLSX'],
      ['a workbook of arrears', 'XLSX'],
      ['worksheet of meter readings', 'XLSX'],
    ])('honours the format named in %p', (instruction, expected) => {
      expect(detectExplicitFormat(instruction)).toBe(expected);
    });

    it('leaves the choice to the model when no format is named', () => {
      expect(detectExplicitFormat('a report of overdue tenants')).toBeNull();
    });

    it('leaves the choice to the model when both are named', () => {
      expect(detectExplicitFormat('pdf and excel both please')).toBeNull();
    });

    it.each(['a balance sheet for Q3', 'fact sheet for the property', 'the term sheet'])(
      'does not read %p as a spreadsheet request',
      (instruction) => {
        expect(detectExplicitFormat(instruction)).toBeNull();
      },
    );

    it('does not match a format word inside a longer word', () => {
      expect(detectExplicitFormat('timesheet for the caretaker')).toBeNull();
    });
  });

  describe('toFileStem', () => {
    it('slugs a title', () => {
      expect(toFileStem('Notice of Overdue Rent — Unit 4B')).toBe('notice-of-overdue-rent-unit-4b');
    });

    it('drops currency marks and punctuation', () => {
      expect(toFileStem('Arrears ₱12,500.00 (June)')).toBe('arrears-1250000-june');
    });

    it('never returns an empty name', () => {
      expect(toFileStem('₱₱₱')).toBe('kit-document');
      expect(toFileStem('   ')).toBe('kit-document');
    });

    it('trims to a sane length without a trailing dash', () => {
      const stem = toFileStem('a '.repeat(60));
      expect(stem.length).toBeLessThanOrEqual(60);
      expect(stem.endsWith('-')).toBe(false);
    });
  });
});
