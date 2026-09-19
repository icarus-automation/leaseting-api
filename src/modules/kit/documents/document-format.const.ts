import { KitDocumentFormat } from '@prisma/client';

import { PDF_ROW_LIMIT, XLSX_ROW_LIMIT } from '../data/row-limits.const';

export interface DocumentFormatFacts {
  extension: string;
  contentType: string;
  rowLimit: number;
}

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

export function rowLimitFor(format: KitDocumentFormat): number {
  return DOCUMENT_FORMATS[format].rowLimit;
}
