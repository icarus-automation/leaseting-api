import { KitDocumentFormat } from '@prisma/client';

import type { DocumentShape } from '../data/data-plan';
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
 * Picks the format — the whole standard, in four lines.
 *
 * This used to be the model's own choice, made while it wrote the document,
 * and it was the single most-complained-about thing about /document: the same
 * request twice running came back once as a spreadsheet and once as a PDF.
 * Nothing about that decision needs a completion. What the file *is* — a grid
 * of records or something written to be read — is settled by the router at
 * temperature 0, and everything after it is arithmetic:
 *
 * 1. The user named a format. Nothing overrides that.
 * 2. More rows than a page can carry. Nobody wants seventeen pages of grid,
 *    and no wording makes a PDF able to hold them.
 * 3. A list of records is a spreadsheet, because that is where you sort,
 *    filter and total it.
 * 4. Everything else is a PDF — including the case where the router did not
 *    call it, since a document nobody could classify is one to be read.
 *
 * Resolved *before* the document is written rather than after, so the model
 * knows which medium it is writing for and can shape the content to it.
 */
export function resolveFormat(
  explicit: KitDocumentFormat | null,
  shape: DocumentShape | null | undefined,
  rowCount: number,
): KitDocumentFormat {
  if (explicit) return explicit;
  if (rowCount > PDF_ROW_LIMIT) return KitDocumentFormat.XLSX;
  return shape === 'list' ? KitDocumentFormat.XLSX : KitDocumentFormat.PDF;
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
  const data = fromDataset(result, placeholder?.columns ?? [], {
    caption: placeholder?.caption,
    // A spreadsheet gets every column the dataset has. Columns are free there
    // — they sort, they hide, they are why the user asked for a workbook — and
    // a thin one is the single most common reason to come back and ask again.
    // A page is the opposite: width is scarce, so it gets only what was asked.
    allColumns: format === KitDocumentFormat.XLSX,
  });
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
