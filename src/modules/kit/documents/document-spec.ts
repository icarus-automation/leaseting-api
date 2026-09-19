import { z } from 'zod';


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
  z.object({
    type: z.literal('fields'),
    items: z.array(fieldSchema).min(1).max(30),
  }),
  z.object({
    type: z.literal('table'),
    caption: z.string().max(200).optional(),
    columns: z.array(z.string().max(120)).min(1).max(12),
    rows: z.array(z.array(z.string().max(MAX_INLINE))).max(500),
    emphasizeLastRow: z.coerce.boolean().default(false),
  }),
  z.object({
    type: z.literal('dataset'),
    caption: z.string().max(200).optional(),
    columns: z.array(z.string().max(60)).max(12).default([]),
  }),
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
  title: z.string().min(1).max(160),
  subtitle: z.string().max(200).optional(),
  fileName: z.string().max(80).optional(),
  reply: z.string().min(1).max(400),
  blocks: z.array(blockSchema).min(1).max(80),
});

export type DocumentBlock = z.infer<typeof blockSchema>;
export type DocumentSpec = z.infer<typeof documentSpecSchema>;
export type TableBlock = Extract<DocumentBlock, { type: 'table' }>;
export type DatasetBlock = Extract<DocumentBlock, { type: 'dataset' }>;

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
