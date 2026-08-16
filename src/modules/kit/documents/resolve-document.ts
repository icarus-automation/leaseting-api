import { KitDocumentFormat } from '@prisma/client';

import { PDF_ROW_LIMIT, XLSX_ROW_LIMIT } from '../data/row-limits.const';
import type { DatasetResult } from '../data/dataset.types';
import type { DatasetBlock, DocumentBlock, DocumentSpec } from './document-spec';
import { type RenderTable, fromDataset } from './render-table';

export interface ResolvedDocument {
  spec: DocumentSpec;
  /** What the renderer puts where the dataset block sits. */
  data: RenderTable | null;
}

/** How many rows the medium can carry before it stops being readable. */
export function rowLimitFor(format: KitDocumentFormat): number {
  return format === KitDocumentFormat.PDF ? PDF_ROW_LIMIT : XLSX_ROW_LIMIT;
}

/**
 * Picks the format.
 *
 * The user's own words win outright. Failing that, a result too long for a PDF
 * decides it: nobody asked for seventeen pages of grid, and when they did not
 * name a format, choosing the one that can actually hold their data is the
 * whole point of letting us choose.
 */
export function resolveFormat(
  explicit: KitDocumentFormat | null,
  modelPick: KitDocumentFormat,
  rowCount: number,
): KitDocumentFormat {
  if (explicit) return explicit;
  if (rowCount > PDF_ROW_LIMIT) return KitDocumentFormat.XLSX;
  return modelPick;
}

/** Cuts a result down to what the chosen format can hold. */
export function capRows(result: DatasetResult, limit: number): DatasetResult {
  if (result.rows.length <= limit) return result;
  return { ...result, rows: result.rows.slice(0, limit), truncated: true };
}

/**
 * Splices the retrieved rows into the spec.
 *
 * Three cases, and the two unhappy ones are the reason this exists:
 * - rows and a placeholder — the ordinary path;
 * - rows but no placeholder, because the model forgot one — appended, since
 *   silently dropping the data the user asked for is the worst outcome here;
 * - a placeholder and no rows — removed, so the document never carries an
 *   empty grid under a heading promising records.
 */
export function resolveDocument(
  spec: DocumentSpec,
  result: DatasetResult | null,
  format: KitDocumentFormat,
): ResolvedDocument {
  const hasRows = result !== null && result.rows.length > 0;
  if (!hasRows) {
    return { spec: { ...spec, blocks: spec.blocks.filter((block) => block.type !== 'dataset') }, data: null };
  }

  // Annotated rather than left to the compiler's inferred predicate: the
  // narrowing is what makes `.columns` below legal, and it should be visible.
  const placeholder: DatasetBlock | undefined = spec.blocks.find(
    (block) => block.type === 'dataset',
  );
  const data = fromDataset(result, placeholder?.columns ?? [], placeholder?.caption);
  const note = truncationNote(result, format);

  if (!placeholder) {
    const appended: DocumentBlock[] = [{ type: 'dataset', columns: [] }, ...(note ? [note] : [])];
    return { spec: { ...spec, blocks: [...spec.blocks, ...appended] }, data };
  }

  if (!note) return { spec, data };

  // The caveat belongs directly under the rows it qualifies, not in a footer
  // the reader reaches after they have already acted on a partial list.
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
