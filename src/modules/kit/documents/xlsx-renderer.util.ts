import { type Borders, type Font, Workbook, Worksheet } from 'exceljs';

import { COMPANY_ADDRESS, COMPANY_CONTACT } from '../../../common/constants/letterhead.const';
import type { DocumentBlock, DocumentSpec } from './document-spec';
import { type RenderTable, fromTableBlock } from './render-table';
import { BORDER, INK, MUTED, PRIMARY, TINT, argb, formatStamp } from './render-theme.const';

const MIN_COLUMN_WIDTH = 12;
const MAX_COLUMN_WIDTH = 52;
const MIN_SHEET_WIDTH = 4;
const MAX_SHEET_WIDTH = 12;
const MAX_FREEZE_ROW = 15;
const SHEET_NAME_MAX = 31;
const A4_PAPER_SIZE = 9;
const SUBHEAD_LEVEL = 3;

const COLUMN_PADDING_CHARS = 3;
const DATE_DISPLAY_LENGTH = 10;
const CHARS_PER_COLUMN = 9;
const MIN_CHARS_PER_LINE = 20;
const ROW_HEIGHT_PER_LINE = 15;
const MAX_ROW_HEIGHT = 300;

const LETTERHEAD_ROW = {
  organization: 1,
  address: 2,
  contact: 3,
  title: 5,
  subtitle: 6,
} as const;
const BLANK_ROW = 1;

const SIGNATURE_NAME_OFFSET = 1;
const SIGNATURE_LABEL_OFFSET = 2;
const SIGNATURE_ROWS = 4;

interface SheetFont {
  size: number;
  bold?: boolean;
  italic?: boolean;
  color: string;
}

const FONTS = {
  letterhead: { size: 14, bold: true, color: PRIMARY },
  letterheadMeta: { size: 8, color: MUTED },
  title: { size: 13, bold: true, color: INK },
  subtitle: { size: 9.5, color: MUTED },
  body: { size: 10, color: INK },
  caption: { size: 9, bold: true, color: MUTED },
  tableHeader: { size: 9, bold: true, color: INK },
  tableCell: { size: 9, color: INK },
  tableTotals: { size: 9, bold: true, color: INK },
  fieldLabel: { size: 9, bold: true, color: MUTED },
  fieldValue: { size: 9.5, color: INK },
  scope: { size: 8, italic: true, color: MUTED },
  footer: { size: 8, color: MUTED },
} as const satisfies Record<string, SheetFont>;

const HEADING_FONTS: Record<number, SheetFont> = {
  1: { size: 12, bold: true, color: INK },
  2: { size: 10.5, bold: true, color: INK },
  3: { size: 9, bold: true, color: MUTED },
};

function font(style: SheetFont): Partial<Font> {
  return {
    size: style.size,
    bold: style.bold ?? false,
    italic: style.italic ?? false,
    color: { argb: argb(style.color) },
  };
}

const THIN_BORDER = { style: 'thin' as const, color: { argb: argb(BORDER) } };
const CELL_BORDER: Partial<Borders> = {
  top: THIN_BORDER,
  left: THIN_BORDER,
  bottom: THIN_BORDER,
  right: THIN_BORDER,
};

function solidFill(color: string) {
  return { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: argb(color) } };
}

export interface XlsxRenderInput {
  spec: DocumentSpec;
  organizationName: string;
  preparedBy: string;
  generatedAt: Date;
  data: RenderTable | null;
}

export async function renderXlsx(input: XlsxRenderInput): Promise<Buffer> {
  const { spec, organizationName, preparedBy, generatedAt, data } = input;

  const workbook = new Workbook();
  workbook.creator = 'Leaseting — Kit';
  workbook.created = generatedAt;

  const width = sheetWidth(spec, data);
  const sheet = workbook.addWorksheet(toSheetName(spec.title), {
    pageSetup: { paperSize: A4_PAPER_SIZE, orientation: 'portrait', fitToPage: true, fitToWidth: 1 },
    views: [{ state: 'normal' }],
  });
  sheet.columns = Array.from({ length: width }, () => ({ width: MIN_COLUMN_WIDTH }));

  const firstTableHeaderRow = writeBody(sheet, spec, data, width, organizationName, preparedBy, generatedAt);
  autoSizeColumns(sheet, width);

  if (firstTableHeaderRow !== null && firstTableHeaderRow <= MAX_FREEZE_ROW) {
    sheet.views = [{ state: 'frozen', ySplit: firstTableHeaderRow }];
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function writeBody(
  sheet: Worksheet,
  spec: DocumentSpec,
  data: RenderTable | null,
  width: number,
  organizationName: string,
  preparedBy: string,
  generatedAt: Date,
): number | null {
  let row = writeLetterhead(sheet, spec, organizationName, width);
  let firstTableHeaderRow: number | null = null;

  for (const block of spec.blocks) {
    const result = writeBlock(sheet, row, block, width, data);
    if (firstTableHeaderRow === null && result.headerRow && result.headerColumns) {
      firstTableHeaderRow = result.headerRow;
      sheet.autoFilter = {
        from: { row: result.headerRow, column: 1 },
        to: { row: result.headerRow, column: result.headerColumns },
      };
    }
    row = result.nextRow;
  }

  writeFooter(sheet, row + BLANK_ROW, preparedBy, generatedAt, width);
  return firstTableHeaderRow;
}

function writeLetterhead(
  sheet: Worksheet,
  spec: DocumentSpec,
  organizationName: string,
  width: number,
): number {
  const banner = (rowNo: number, text: string, style: SheetFont) => {
    sheet.mergeCells(rowNo, 1, rowNo, width);
    const cell = sheet.getCell(rowNo, 1);
    cell.value = text;
    cell.font = font(style);
    cell.alignment = { horizontal: 'left', vertical: 'middle' };
  };

  banner(LETTERHEAD_ROW.organization, organizationName.toUpperCase(), FONTS.letterhead);
  banner(LETTERHEAD_ROW.address, COMPANY_ADDRESS, FONTS.letterheadMeta);
  banner(LETTERHEAD_ROW.contact, COMPANY_CONTACT, FONTS.letterheadMeta);
  banner(LETTERHEAD_ROW.title, spec.title, FONTS.title);

  if (!spec.subtitle) return LETTERHEAD_ROW.title + 1 + BLANK_ROW;
  banner(LETTERHEAD_ROW.subtitle, spec.subtitle, FONTS.subtitle);
  return LETTERHEAD_ROW.subtitle + 1 + BLANK_ROW;
}

interface BlockResult {
  nextRow: number;
  headerRow?: number;
  headerColumns?: number;
}

interface BlockContext {
  sheet: Worksheet;
  row: number;
  width: number;
  data: RenderTable | null;
}

const BLOCK_WRITERS: {
  [Type in DocumentBlock['type']]: (
    context: BlockContext,
    block: Extract<DocumentBlock, { type: Type }>,
  ) => BlockResult;
} = {
  heading: ({ sheet, row, width }, block) => ({
    nextRow: writeHeading(sheet, row, block.text, block.level, width),
  }),

  paragraph: ({ sheet, row, width }, block) => ({
    nextRow: writeWrapped(sheet, row, block.text, width, FONTS.body),
  }),

  bullets: ({ sheet, row, width }, block) => ({
    nextRow: writeList(sheet, row, block.items.map((item) => `•  ${item}`), width),
  }),

  numbered: ({ sheet, row, width }, block) => ({
    nextRow: writeList(sheet, row, block.items.map((item, index) => `${index + 1}.  ${item}`), width),
  }),

  fields: ({ sheet, row, width }, block) => {
    for (const [index, item] of block.items.entries()) {
      const target = row + index;
      const label = sheet.getCell(target, 1);
      label.value = item.label;
      label.font = font(FONTS.fieldLabel);

      sheet.mergeCells(target, 2, target, width);
      const value = sheet.getCell(target, 2);
      value.value = item.value;
      value.font = font(FONTS.fieldValue);
      value.alignment = { horizontal: 'left', wrapText: true };
    }
    return { nextRow: row + block.items.length + BLANK_ROW };
  },

  table: ({ sheet, row }, block) => writeTable(sheet, row, fromTableBlock(block)),

  dataset: ({ sheet, row, data }) => (data ? writeTable(sheet, row, data) : { nextRow: row }),

  note: ({ sheet, row, width }, block) => {
    const nextRow = writeWrapped(sheet, row, block.text, width, FONTS.body);
    const cell = sheet.getCell(row, 1);
    cell.fill = solidFill(TINT);
    cell.border = { left: { style: 'medium', color: { argb: argb(PRIMARY) } } };
    return { nextRow };
  },

  signature: ({ sheet, row }, block) => {
    for (const [index, item] of block.items.entries()) {
      const column = index + 1;
      const nameCell = sheet.getCell(row + SIGNATURE_NAME_OFFSET, column);
      nameCell.value = item.name ?? '';
      nameCell.font = font(FONTS.fieldValue);
      nameCell.border = { bottom: { style: 'thin', color: { argb: argb(MUTED) } } };

      const labelCell = sheet.getCell(row + SIGNATURE_LABEL_OFFSET, column);
      labelCell.value = item.label;
      labelCell.font = font(FONTS.fieldLabel);
    }
    return { nextRow: row + SIGNATURE_ROWS };
  },

  divider: ({ sheet, row, width }) => {
    sheet.mergeCells(row, 1, row, width);
    sheet.getCell(row, 1).border = { bottom: THIN_BORDER };
    return { nextRow: row + 1 + BLANK_ROW };
  },
};

function writeBlock(
  sheet: Worksheet,
  row: number,
  block: DocumentBlock,
  width: number,
  data: RenderTable | null,
): BlockResult {
  const write: (context: BlockContext, block: never) => BlockResult = BLOCK_WRITERS[block.type];
  return write({ sheet, row, width, data }, block as never);
}

function writeHeading(sheet: Worksheet, row: number, text: string, level: number, width: number): number {
  sheet.mergeCells(row, 1, row, width);
  const cell = sheet.getCell(row, 1);
  cell.value = level === SUBHEAD_LEVEL ? text.toUpperCase() : text;
  cell.font = font(HEADING_FONTS[level] ?? HEADING_FONTS[1]);
  cell.alignment = { vertical: 'middle' };
  return row + 1;
}

function writeWrapped(
  sheet: Worksheet,
  row: number,
  text: string,
  width: number,
  style: SheetFont,
): number {
  sheet.mergeCells(row, 1, row, width);
  const cell = sheet.getCell(row, 1);
  cell.value = text;
  cell.font = font(style);
  cell.alignment = { wrapText: true, vertical: 'top' };
  sheet.getRow(row).height = estimateHeight(text, width);
  return row + 1 + BLANK_ROW;
}

function writeList(sheet: Worksheet, row: number, lines: string[], width: number): number {
  for (const [index, line] of lines.entries()) {
    const target = row + index;
    sheet.mergeCells(target, 1, target, width);
    const cell = sheet.getCell(target, 1);
    cell.value = line;
    cell.font = font(FONTS.body);
    cell.alignment = { wrapText: true, vertical: 'top' };
    sheet.getRow(target).height = estimateHeight(line, width);
  }
  return row + lines.length + BLANK_ROW;
}

function writeTable(sheet: Worksheet, row: number, table: RenderTable): BlockResult {
  const headerRow = table.caption ? row + 1 : row;
  if (table.caption) writeTableCaption(sheet, row, table);

  writeTableHeader(sheet, headerRow, table);
  writeTableRows(sheet, headerRow, table);

  let nextRow = headerRow + table.rows.length + 1;
  if (table.scope) {
    const cell = sheet.getCell(nextRow, 1);
    cell.value = table.scope;
    cell.font = font(FONTS.scope);
    sheet.mergeCells(nextRow, 1, nextRow, table.columns.length);
    nextRow += 1;
  }

  return { nextRow: nextRow + BLANK_ROW, headerRow, headerColumns: table.columns.length };
}

function writeTableCaption(sheet: Worksheet, row: number, table: RenderTable): void {
  const cell = sheet.getCell(row, 1);
  cell.value = table.caption?.toUpperCase();
  cell.font = font(FONTS.caption);
  sheet.mergeCells(row, 1, row, table.columns.length);
}

function writeTableHeader(sheet: Worksheet, headerRow: number, table: RenderTable): void {
  for (const [index, column] of table.columns.entries()) {
    const cell = sheet.getCell(headerRow, index + 1);
    cell.value = column;
    cell.font = font(FONTS.tableHeader);
    cell.fill = solidFill(TINT);
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = CELL_BORDER;
  }
}

function writeTableRows(sheet: Worksheet, headerRow: number, table: RenderTable): void {
  const lastRowIndex = table.rows.length - 1;

  for (const [rowIndex, values] of table.rows.entries()) {
    const target = headerRow + 1 + rowIndex;
    const isTotals = table.emphasizeLastRow && rowIndex === lastRowIndex;

    for (const [index, cellSpec] of values.entries()) {
      const cell = sheet.getCell(target, index + 1);

      if (cellSpec.value !== undefined) {
        cell.value = cellSpec.value;
        if (cellSpec.numFmt) cell.numFmt = cellSpec.numFmt;
        cell.alignment = { horizontal: cellSpec.align };
      } else {
        cell.value = cellSpec.text;
        cell.alignment = { horizontal: cellSpec.align, wrapText: true, vertical: 'top' };
      }

      cell.font = font(isTotals ? FONTS.tableTotals : FONTS.tableCell);
      cell.border = CELL_BORDER;
      if (isTotals) cell.fill = solidFill(TINT);
    }
  }
}

function writeFooter(
  sheet: Worksheet,
  row: number,
  preparedBy: string,
  generatedAt: Date,
  width: number,
): void {
  sheet.mergeCells(row, 1, row, width);
  const cell = sheet.getCell(row, 1);
  cell.value = `Prepared by ${preparedBy} · ${formatStamp(generatedAt)}`;
  cell.font = font(FONTS.footer);
}

function sheetWidth(spec: DocumentSpec, data: RenderTable | null): number {
  const widest = spec.blocks.reduce(
    (max, block) => (block.type === 'table' ? Math.max(max, block.columns.length) : max),
    data?.columns.length ?? 0,
  );
  return Math.min(Math.max(widest, MIN_SHEET_WIDTH), MAX_SHEET_WIDTH);
}

function autoSizeColumns(sheet: Worksheet, width: number): void {
  for (let column = 1; column <= width; column += 1) {
    let longest = MIN_COLUMN_WIDTH;
    sheet.getColumn(column).eachCell({ includeEmpty: false }, (cell) => {
      if (cell.isMerged) return;
      longest = Math.max(longest, displayLength(cell.value) + COLUMN_PADDING_CHARS);
    });
    sheet.getColumn(column).width = Math.min(longest, MAX_COLUMN_WIDTH);
  }
}

function displayLength(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).length;
  if (value instanceof Date) return DATE_DISPLAY_LENGTH;
  return 0;
}

function estimateHeight(text: string, width: number): number {
  const perLine = Math.max(width * CHARS_PER_COLUMN, MIN_CHARS_PER_LINE);
  const lines = Math.ceil(text.length / perLine);
  return Math.min(Math.max(lines, 1) * ROW_HEIGHT_PER_LINE, MAX_ROW_HEIGHT);
}

function toSheetName(title: string): string {
  const cleaned = title.replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, SHEET_NAME_MAX) || 'Document';
}
