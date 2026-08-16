import { documentSpecSchema, normalizeSpec } from './document-spec';

const base = {
  format: 'PDF' as const,
  title: 'Notice of Overdue Rent',
  reply: 'Here is the notice.',
};

describe('documentSpecSchema', () => {
  it('accepts a minimal document', () => {
    const parsed = documentSpecSchema.safeParse({
      ...base,
      blocks: [{ type: 'paragraph', text: 'Please settle the balance.' }],
    });
    expect(parsed.success).toBe(true);
  });

  it('defaults a heading to the top level', () => {
    const parsed = documentSpecSchema.parse({
      ...base,
      blocks: [{ type: 'heading', text: 'Amounts outstanding' }],
    });
    expect(parsed.blocks[0]).toEqual({ type: 'heading', text: 'Amounts outstanding', level: 1 });
  });

  it('coerces a level the model sent as a string', () => {
    const parsed = documentSpecSchema.parse({
      ...base,
      blocks: [{ type: 'heading', text: 'Terms', level: '2' }],
    });
    expect(parsed.blocks[0]).toMatchObject({ level: 2 });
  });

  it('rejects an unknown block type rather than dropping it silently', () => {
    const parsed = documentSpecSchema.safeParse({
      ...base,
      blocks: [{ type: 'chart', text: 'nope' }],
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects a document with no blocks', () => {
    expect(documentSpecSchema.safeParse({ ...base, blocks: [] }).success).toBe(false);
  });

  it('rejects a table wider than the renderers can lay out', () => {
    const parsed = documentSpecSchema.safeParse({
      ...base,
      blocks: [
        {
          type: 'table',
          columns: Array.from({ length: 13 }, (_, index) => `C${index}`),
          rows: [],
        },
      ],
    });
    expect(parsed.success).toBe(false);
  });
});

describe('normalizeSpec', () => {
  it('squares ragged rows against the column count', () => {
    const spec = documentSpecSchema.parse({
      ...base,
      blocks: [
        {
          type: 'table',
          columns: ['Unit', 'Tenant', 'Amount'],
          rows: [['1A', 'J. Santos', '₱10,000.00'], ['1B'], ['2A', 'R. Cruz', '₱9,000.00', 'extra']],
        },
      ],
    });

    const normalized = normalizeSpec(spec);
    const block = normalized.blocks[0];
    if (block.type !== 'table') throw new Error('expected a table block');

    expect(block.rows).toEqual([
      ['1A', 'J. Santos', '₱10,000.00'],
      ['1B', '', ''],
      ['2A', 'R. Cruz', '₱9,000.00'],
    ]);
  });

  it('leaves non-table blocks untouched', () => {
    const spec = documentSpecSchema.parse({
      ...base,
      blocks: [{ type: 'bullets', items: ['One', 'Two'] }],
    });
    expect(normalizeSpec(spec).blocks).toEqual(spec.blocks);
  });
});

describe('normalizeSpec — dataset blocks', () => {
  it('keeps one dataset block and drops any repeat of it', () => {
    const spec = documentSpecSchema.parse({
      format: 'XLSX',
      title: 'Unpaid',
      reply: 'Done.',
      blocks: [
        { type: 'dataset', columns: ['tenantName'] },
        { type: 'paragraph', text: 'Between.' },
        { type: 'dataset', columns: ['balance'] },
      ],
    });

    const blocks = normalizeSpec(spec).blocks;
    expect(blocks.filter((block) => block.type === 'dataset')).toHaveLength(1);
    // The first one wins: it is where the model meant the rows to go.
    expect(blocks[0]).toMatchObject({ type: 'dataset', columns: ['tenantName'] });
    expect(blocks).toHaveLength(2);
  });

  it('defaults a dataset block with no columns to an empty selection', () => {
    const spec = documentSpecSchema.parse({
      format: 'XLSX',
      title: 'Unpaid',
      reply: 'Done.',
      blocks: [{ type: 'dataset' }],
    });
    expect(spec.blocks[0]).toMatchObject({ type: 'dataset', columns: [] });
  });
});
