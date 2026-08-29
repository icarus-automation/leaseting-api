import { KitDocumentFormat } from '@prisma/client';

import { fixtureResult, fixtureRow } from '../data/dataset-fixture';
import { PDF_ROW_LIMIT, XLSX_ROW_LIMIT } from '../data/row-limits.const';
import { rowLimitFor } from './document-format.const';
import type { DocumentBlock, DocumentSpec } from './document-spec';
import { capRows, resolveDocument, resolveFormat } from './resolve-document';

const spec = (blocks: DocumentBlock[]): DocumentSpec => ({
  title: 'Unpaid Tenants',
  reply: 'Here it is.',
  blocks,
});

const rows = (count: number) => Array.from({ length: count }, () => fixtureRow());

describe('resolveFormat', () => {
  it('obeys the user over everything else', () => {
    expect(resolveFormat(KitDocumentFormat.PDF, 'list', 9_000)).toBe('PDF');
    expect(resolveFormat(KitDocumentFormat.XLSX, 'letter', 1)).toBe('XLSX');
  });

  it('puts a list of records in a spreadsheet', () => {
    expect(resolveFormat(null, 'list', 12)).toBe('XLSX');
  });

  it('puts anything written to be read on a page', () => {
    expect(resolveFormat(null, 'letter', 12)).toBe('PDF');
  });

  it('reaches for a spreadsheet when the rows would not fit in a readable PDF', () => {
    expect(resolveFormat(null, 'letter', PDF_ROW_LIMIT + 1)).toBe('XLSX');
  });

  it('leaves a letter that does fit on a page', () => {
    expect(resolveFormat(null, 'letter', PDF_ROW_LIMIT)).toBe('PDF');
  });

  it('falls back to a page when the router did not classify it', () => {
    // A request nobody could call a list is one meant to be read, and a page
    // is the medium that degrades gracefully: prose in a spreadsheet is a mess,
    // a small grid on a page is fine.
    expect(resolveFormat(null, null, 4)).toBe('PDF');
    expect(resolveFormat(null, undefined, 0)).toBe('PDF');
  });

  it('is the same answer every time for the same request', () => {
    // The whole point. This used to be the model's choice, so two identical
    // asks could come back as a spreadsheet and a PDF.
    const answers = Array.from({ length: 5 }, () => resolveFormat(null, 'list', 40));
    expect(new Set(answers).size).toBe(1);
  });
});

describe('rowLimitFor', () => {
  it('gives a spreadsheet far more room than a page', () => {
    expect(rowLimitFor(KitDocumentFormat.PDF)).toBe(PDF_ROW_LIMIT);
    expect(rowLimitFor(KitDocumentFormat.XLSX)).toBe(XLSX_ROW_LIMIT);
    expect(XLSX_ROW_LIMIT).toBeGreaterThan(PDF_ROW_LIMIT);
  });
});

describe('capRows', () => {
  it('leaves a list that fits untouched', () => {
    const result = capRows(fixtureResult(rows(3)), 10);
    expect(result.rows).toHaveLength(3);
    expect(result.truncated).toBe(false);
  });

  it('marks a list it had to cut, so the document can admit it', () => {
    const result = capRows(fixtureResult(rows(12)), 10);
    expect(result.rows).toHaveLength(10);
    expect(result.truncated).toBe(true);
  });
});

describe('resolveDocument', () => {
  const placeholder: DocumentBlock = { type: 'dataset', columns: ['tenantName', 'balance'] };

  it('fills the placeholder the model left', () => {
    const resolved = resolveDocument(
      spec([{ type: 'paragraph', text: 'As of today.' }, placeholder]),
      fixtureResult(rows(2)),
      KitDocumentFormat.PDF,
    );
    expect(resolved.data?.columns).toEqual(['Tenant', 'Balance']);
    expect(resolved.spec.blocks).toHaveLength(2);
  });

  it('appends one when the model forgot, rather than dropping the data', () => {
    const resolved = resolveDocument(
      spec([{ type: 'paragraph', text: 'As of today.' }]),
      fixtureResult(rows(2)),
      KitDocumentFormat.PDF,
    );
    expect(resolved.data).not.toBeNull();
    expect(resolved.spec.blocks.at(-1)).toMatchObject({ type: 'dataset' });
  });

  it('removes the placeholder when nothing was found, leaving no empty grid', () => {
    const resolved = resolveDocument(
      spec([{ type: 'paragraph', text: 'Nothing due.' }, placeholder]),
      fixtureResult([]),
      KitDocumentFormat.PDF,
    );
    expect(resolved.data).toBeNull();
    expect(resolved.spec.blocks.some((block) => block.type === 'dataset')).toBe(false);
  });

  it('removes it just the same when no lookup ran at all', () => {
    const resolved = resolveDocument(spec([placeholder]), null, KitDocumentFormat.PDF);
    expect(resolved.spec.blocks).toHaveLength(0);
    expect(resolved.data).toBeNull();
  });

  it('warns directly under the rows when the list was cut short', () => {
    const resolved = resolveDocument(
      spec([placeholder, { type: 'paragraph', text: 'Trailing.' }]),
      fixtureResult(rows(2), true),
      KitDocumentFormat.PDF,
    );
    expect(resolved.spec.blocks[1]).toMatchObject({ type: 'note' });
    expect(resolved.spec.blocks[1]).toHaveProperty(
      'text',
      expect.stringContaining('as a spreadsheet'),
    );
  });

  it('does not tell a spreadsheet reader to ask for a spreadsheet', () => {
    const resolved = resolveDocument(
      spec([placeholder]),
      fixtureResult(rows(2), true),
      KitDocumentFormat.XLSX,
    );
    expect(resolved.spec.blocks[1]).toHaveProperty(
      'text',
      expect.not.stringContaining('as a spreadsheet'),
    );
  });

  it('stays quiet when the list is complete', () => {
    const resolved = resolveDocument(
      spec([placeholder]),
      fixtureResult(rows(2)),
      KitDocumentFormat.PDF,
    );
    expect(resolved.spec.blocks).toHaveLength(1);
  });
});
