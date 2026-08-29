import { KitDocumentFormat } from '@prisma/client';

import { PDF_ROW_LIMIT, XLSX_ROW_LIMIT } from '../data/row-limits.const';

/** Everything that differs between the two media, in one place per medium. */
export interface DocumentFormatFacts {
  /** The extension the download carries, without the dot. */
  extension: string;
  contentType: string;
  /** How many rows the medium can carry before it stops being readable. */
  rowLimit: number;
}

/**
 * The facts about each format, keyed by the format.
 *
 * One table rather than four `format === PDF ? … : …` expressions spread over
 * the service, the resolver and the prompt: adding a third medium was four
 * edits in four files, and missing one of them meant an .xlsx served as a PDF.
 * A `Record` keyed by the enum makes the compiler ask for every column.
 */
export const DOCUMENT_FORMATS: Readonly<Record<KitDocumentFormat, DocumentFormatFacts>> = {
  [KitDocumentFormat.PDF]: {
    extension: 'pdf',
    contentType: 'application/pdf',
    rowLimit: PDF_ROW_LIMIT,
  },
  [KitDocumentFormat.XLSX]: {
    extension: 'xlsx',
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    rowLimit: XLSX_ROW_LIMIT,
  },
};

/** How many rows the medium can carry before it stops being readable. */
export function rowLimitFor(format: KitDocumentFormat): number {
  return DOCUMENT_FORMATS[format].rowLimit;
}
