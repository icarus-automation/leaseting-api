import { KitDocumentFormat } from '@prisma/client';

import type { DocumentShape } from '../data/data-plan';
import { PDF_ROW_LIMIT } from '../data/row-limits.const';
import type { DatasetResult } from '../data/dataset.types';
import type { DatasetBlock, DocumentBlock, DocumentSpec } from './document-spec';
import { type RenderTable, fromDataset } from './render-table';

export interface ResolvedDocument {
  spec: DocumentSpec;
  data: RenderTable | null;
}

export function resolveFormat(
  explicit: KitDocumentFormat | null,
  shape: DocumentShape | null | undefined,
  rowCount: number,
): KitDocumentFormat {
  if (explicit) return explicit;
  if (rowCount > PDF_ROW_LIMIT) return KitDocumentFormat.XLSX;
  return shape === 'list' ? KitDocumentFormat.XLSX : KitDocumentFormat.PDF;
}

export function capRows(result: DatasetResult, limit: number): DatasetResult {
  if (result.rows.length <= limit) return result;
  return { ...result, rows: result.rows.slice(0, limit), truncated: true };
}

export function resolveDocument(
  spec: DocumentSpec,
  result: DatasetResult | null,
  format: KitDocumentFormat,
): ResolvedDocument {
  const hasRows = result !== null && result.rows.length > 0;
  if (!hasRows) {
    return { spec: { ...spec, blocks: spec.blocks.filter((block) => block.type !== 'dataset') }, data: null };
  }

  const placeholder: DatasetBlock | undefined = spec.blocks.find(
    (block) => block.type === 'dataset',
  );
  const data = fromDataset(result, placeholder?.columns ?? [], {
    caption: placeholder?.caption,
    allColumns: format === KitDocumentFormat.XLSX,
  });
  const note = truncationNote(result, format);

  if (!placeholder) {
    const appended: DocumentBlock[] = [{ type: 'dataset', columns: [] }, ...(note ? [note] : [])];
    return { spec: { ...spec, blocks: [...spec.blocks, ...appended] }, data };
  }

  if (!note) return { spec, data };

  const blocks = spec.blocks.flatMap<DocumentBlock>((block) =>
    block === placeholder ? [block, note] : [block],
  );
  return { spec: { ...spec, blocks }, data };
}

function truncationNote(result: DatasetResult, format: KitDocumentFormat): DocumentBlock | null {
  if (!result.truncated) return null;

  const shown = result.rows.length.toLocaleString('en-US');
  const suffix =
    format === KitDocumentFormat.PDF
      ? ' Ask for the same list as a spreadsheet to get all of them.'
      : '';
  return {
    type: 'note',
    text: `This shows the first ${shown} rows; more matched than fit in one file.${suffix}`,
  };
}
