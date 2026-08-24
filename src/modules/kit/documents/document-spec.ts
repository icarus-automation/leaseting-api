import { z } from 'zod';

/**
 * The contract between the model and the renderers.
 *
 * Kit does not draw a document — it describes one, and a renderer here turns
 * that description into bytes. Everything visual (fonts, margins, letterhead,
 * table styling, page numbers) is decided by our code, not the model, so a
 * badly-behaved completion can produce a *wrong* document but never an ugly or
 * unopenable one.
 *
 * The caps below are not cosmetic. They bound what a single completion can
 * cost us to render, and they keep the whole spec inside the model's reply
 * budget so it is never truncated mid-JSON.
 */

const MAX_INLINE = 500;
const MAX_PARAGRAPH = 4000;

const fieldSchema = z.object({
  label: z.string().min(1).max(120),
  value: z.string().max(MAX_INLINE),
});

const signerSchema = z.object({
  label: z.string().min(1).max(120),
  name: z.string().max(120).optional(),
});

const blockSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('heading'),
    text: z.string().min(1).max(200),
    /** 1 is a section, 3 is a minor sub-head. The document title is separate. */
    level: z.coerce.number().int().min(1).max(3).default(1),
  }),
  z.object({
    type: z.literal('paragraph'),
    text: z.string().min(1).max(MAX_PARAGRAPH),
  }),
  z.object({
    type: z.literal('bullets'),
    items: z.array(z.string().min(1).max(MAX_INLINE)).min(1).max(60),
  }),
  z.object({
    type: z.literal('numbered'),
    items: z.array(z.string().min(1).max(MAX_INLINE)).min(1).max(60),
  }),
  /** Label/value metadata — "Tenant: …", "Unit: …". Two aligned columns. */
  z.object({
    type: z.literal('fields'),
    items: z.array(fieldSchema).min(1).max(30),
  }),
  z.object({
    type: z.literal('table'),
    caption: z.string().max(200).optional(),
    columns: z.array(z.string().max(120)).min(1).max(12),
    rows: z.array(z.array(z.string().max(MAX_INLINE))).max(500),
    /** Marks a trailing totals/summary row so both renderers can bold it. */
    emphasizeLastRow: z.coerce.boolean().default(false),
  }),
  /**
   * Where the retrieved records go.
   *
   * The model places and captions the table and chooses its columns; the rows
   * are spliced in by the renderer. It never transcribes a figure, so a bad
   * completion can pick the wrong columns but cannot restate a balance wrongly
   * — which is the one error nobody reading the document would catch.
   */
  z.object({
    type: z.literal('dataset'),
    caption: z.string().max(200).optional(),
    /** Column ids from the list in the prompt. Empty means the default set. */
    columns: z.array(z.string().max(60)).max(12).default([]),
  }),
  /** A boxed aside — payment terms, a caveat, a reminder. */
  z.object({
    type: z.literal('note'),
    text: z.string().min(1).max(MAX_PARAGRAPH),
  }),
  z.object({
    type: z.literal('signature'),
    items: z.array(signerSchema).min(1).max(4),
  }),
  z.object({ type: z.literal('divider') }),
]);

export const documentSpecSchema = z.object({
  /**
   * No `format` field, deliberately. The medium is settled before this call by
   * resolveFormat() and handed to the model in its prompt, so the spec cannot
   * disagree with the file it ends up in — and the same request stops coming
   * back as a spreadsheet one day and a PDF the next.
   */
  title: z.string().min(1).max(160),
  subtitle: z.string().max(200).optional(),
  /** Slug only — the renderer owns the extension. */
  fileName: z.string().max(80).optional(),
  /** One line for the chat bubble the card hangs under. */
  reply: z.string().min(1).max(400),
  blocks: z.array(blockSchema).min(1).max(80),
});

export type DocumentBlock = z.infer<typeof blockSchema>;
export type DocumentSpec = z.infer<typeof documentSpecSchema>;
export type TableBlock = Extract<DocumentBlock, { type: 'table' }>;
export type DatasetBlock = Extract<DocumentBlock, { type: 'dataset' }>;

/**
 * Squares every table's rows against its own column count, and reduces the
 * spec to at most one dataset block.
 *
 * Models miscount columns on long tables, and a ragged row is a rendering
 * fault in both pdfmake and exceljs. Padding is strictly better than failing
 * the whole request over one short row — the user still gets their document,
 * with a visibly blank cell where the model dropped a value.
 *
 * One dataset per document because one query ran: a second block would print
 * the same rows again under a different heading, which reads as two findings.
 */
export function normalizeSpec(spec: DocumentSpec): DocumentSpec {
  let datasetSeen = false;

  const blocks = spec.blocks.flatMap<DocumentBlock>((block) => {
    if (block.type === 'dataset') {
      if (datasetSeen) return [];
      datasetSeen = true;
      return [block];
    }
    if (block.type !== 'table') return [block];

    const width = block.columns.length;
    return [
      {
        ...block,
        rows: block.rows.map((row) =>
          row.length === width
            ? row
            : Array.from({ length: width }, (_, index) => row[index] ?? ''),
        ),
      },
    ];
  });

  return { ...spec, blocks };
}
