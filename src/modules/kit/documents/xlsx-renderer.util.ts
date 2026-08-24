import { Workbook, Worksheet } from 'exceljs';

import { COMPANY_ADDRESS, COMPANY_CONTACT } from '../../../common/constants/letterhead.const';
import type { DocumentBlock, DocumentSpec } from './document-spec';
import { type RenderTable, fromTableBlock } from './render-table';

/** ARGB twins of the PDF palette — see pdf-renderer.util.ts for provenance. */
const INK = 'FF07090C';
const MUTED = 'FF6E7279';
const PRIMARY = 'FF2C5DBD';
const BORDER = 'FFD5D7DB';
const TINT = 'FFEFF5FF';

const MIN_COLUMN_WIDTH = 12;
const MAX_COLUMN_WIDTH = 52;
const MIN_SHEET_WIDTH = 4;
const MAX_SHEET_WIDTH = 12;
/** Freezing further down than this would eat most of the viewport. */
const MAX_FREEZE_ROW = 15;
/** Excel's own limit, minus the characters it forbids in a tab name. */
const SHEET_NAME_MAX = 31;

const THIN_BORDER = { style: 'thin' as const, color: { argb: BORDER } };

export interface XlsxRenderInput {
  spec: DocumentSpec;
  organizationName: string;
  preparedBy: string;
  generatedAt: Date;
  /** Rows behind the spec's dataset block, already projected to columns. */
  data: RenderTable | null;
}

/**
 * Renders the spec to .xlsx bytes as a single sheet.
 *
 * One sheet, not one per table: the blocks arrive as a single ordered
 * narrative, and splitting them across tabs would strip the headings and notes
 * away from the figures they explain.
 */
export async function renderXlsx(input: XlsxRenderInput): Promise<Buffer> {
  const { spec, organizationName, preparedBy, generatedAt, data } = input;

  const workbook = new Workbook();
  workbook.creator = 'Leaseting — Kit';
  workbook.created = generatedAt;

  const width = sheetWidth(spec, data);
  const sheet = workbook.addWorksheet(toSheetName(spec.title), {
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1 },
    views: [{ state: 'normal' }],
  });
  sheet.columns = Array.from({ length: width }, () => ({ width: MIN_COLUMN_WIDTH }));

  let row = writeLetterhead(sheet, spec, organizationName, width);
  let firstTableHeaderRow: number | null = null;

  for (const block of spec.blocks) {
    const result = writeBlock(sheet, row, block, width, data);
    // Filter and freeze on the first grid, whichever kind it is: that is the
    // one the reader lands on and starts sorting.
    if (firstTableHeaderRow === null && result.headerRow && result.headerColumns) {
      firstTableHeaderRow = result.headerRow;
      sheet.autoFilter = {
        from: { row: result.headerRow, column: 1 },
        to: { row: result.headerRow, column: result.headerColumns },
      };
    }
    row = result.nextRow;
  }

  writeFooter(sheet, row + 1, preparedBy, generatedAt, width);
  autoSizeColumns(sheet, width);

  if (firstTableHeaderRow !== null && firstTableHeaderRow <= MAX_FREEZE_ROW) {
    sheet.views = [{ state: 'frozen', ySplit: firstTableHeaderRow }];
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function writeLetterhead(
  sheet: Worksheet,
  spec: DocumentSpec,
  organizationName: string,
  width: number,
): number {
  const banner = (rowNo: number, text: string, font: Partial<{ size: number; bold: boolean; color: string }>) => {
    sheet.mergeCells(rowNo, 1, rowNo, width);
    const cell = sheet.getCell(rowNo, 1);
    cell.value = text;
    cell.font = { size: font.size ?? 10, bold: font.bold ?? false, color: { argb: font.color ?? INK } };
    cell.alignment = { horizontal: 'left', vertical: 'middle' };
  };

  banner(1, organizationName.toUpperCase(), { size: 14, bold: true, color: PRIMARY });
  banner(2, COMPANY_ADDRESS, { size: 8, color: MUTED });
  banner(3, COMPANY_CONTACT, { size: 8, color: MUTED });
  banner(5, spec.title, { size: 13, bold: true });

  if (!spec.subtitle) return 7;
  banner(6, spec.subtitle, { size: 9.5, color: MUTED });
  return 8;
}

interface BlockResult {
  nextRow: number;
  /** Set for tables, so the caller can freeze and filter on it. */
  headerRow?: number;
  headerColumns?: number;
}

function writeBlock(
  sheet: Worksheet,
  row: number,
  block: DocumentBlock,
  width: number,
  data: RenderTable | null,
): BlockResult {
  switch (block.type) {
    case 'heading':
      return { nextRow: writeHeading(sheet, row, block.text, block.level, width) };

    case 'paragraph':
      return { nextRow: writeWrapped(sheet, row, block.text, width, { color: INK }) };

    case 'bullets':
      return { nextRow: writeList(sheet, row, block.items.map((item) => `•  ${item}`), width) };

    case 'numbered':
      return {
        nextRow: writeList(sheet, row, block.items.map((item, index) => `${index + 1}.  ${item}`), width),
      };

    case 'fields': {
      for (const [index, item] of block.items.entries()) {
        const target = row + index;
        const label = sheet.getCell(target, 1);
        label.value = item.label;
        label.font = { size: 9, bold: true, color: { argb: MUTED } };
        sheet.mergeCells(target, 2, target, width);
        const value = sheet.getCell(target, 2);
        value.value = item.value;
        value.font = { size: 9.5, color: { argb: INK } };
        value.alignment = { horizontal: 'left', wrapText: true };
      }
      return { nextRow: row + block.items.length + 1 };
    }

    case 'table':
      return writeTable(sheet, row, fromTableBlock(block));

    case 'dataset':
      // Null only when a spec reached the renderer unresolved; the service
      // drops the block when retrieval came back with nothing.
      return data ? writeTable(sheet, row, data) : { nextRow: row };

    case 'note': {
      const next = writeWrapped(sheet, row, block.text, width, { color: INK });
      const cell = sheet.getCell(row, 1);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TINT } };
      cell.border = { left: { style: 'medium', color: { argb: PRIMARY } } };
      return { nextRow: next };
    }

    case 'signature': {
      for (const [index, item] of block.items.entries()) {
        const column = index + 1;
        const nameCell = sheet.getCell(row + 1, column);
        nameCell.value = item.name ?? '';
        nameCell.font = { size: 9.5, color: { argb: INK } };
        nameCell.border = { bottom: { style: 'thin', color: { argb: MUTED } } };

        const labelCell = sheet.getCell(row + 2, column);
        labelCell.value = item.label;
        labelCell.font = { size: 9, bold: true, color: { argb: MUTED } };
      }
      return { nextRow: row + 4 };
    }

    case 'divider': {
      sheet.mergeCells(row, 1, row, width);
      sheet.getCell(row, 1).border = { bottom: THIN_BORDER };
      return { nextRow: row + 2 };
    }
  }
}

function writeHeading(sheet: Worksheet, row: number, text: string, level: number, width: number): number {
  sheet.mergeCells(row, 1, row, width);
  const cell = sheet.getCell(row, 1);
  cell.value = level === 3 ? text.toUpperCase() : text;
  cell.font = {
    size: level === 1 ? 12 : level === 2 ? 10.5 : 9,
    bold: true,
    color: { argb: level === 3 ? MUTED : INK },
  };
  cell.alignment = { vertical: 'middle' };
  return row + 1;
}

function writeWrapped(
  sheet: Worksheet,
  row: number,
  text: string,
  width: number,
  font: { color: string },
): number {
  sheet.mergeCells(row, 1, row, width);
  const cell = sheet.getCell(row, 1);
  cell.value = text;
  cell.font = { size: 10, color: { argb: font.color } };
  cell.alignment = { wrapText: true, vertical: 'top' };
  // Merged cells do not auto-fit, so height is estimated from the text length
  // against the merged width. Without this a paragraph shows as one clipped line.
  sheet.getRow(row).height = estimateHeight(text, width);
  return row + 2;
}

function writeList(sheet: Worksheet, row: number, lines: string[], width: number): number {
  for (const [index, line] of lines.entries()) {
    const target = row + index;
    sheet.mergeCells(target, 1, target, width);
    const cell = sheet.getCell(target, 1);
    cell.value = line;
    cell.font = { size: 10, color: { argb: INK } };
    cell.alignment = { wrapText: true, vertical: 'top' };
    sheet.getRow(target).height = estimateHeight(line, width);
  }
  return row + lines.length + 1;
}

function writeTable(sheet: Worksheet, row: number, table: RenderTable): BlockResult {
  let cursor = row;

  if (table.caption) {
    const cell = sheet.getCell(cursor, 1);
    cell.value = table.caption.toUpperCase();
    cell.font = { size: 9, bold: true, color: { argb: MUTED } };
    sheet.mergeCells(cursor, 1, cursor, table.columns.length);
    cursor += 1;
  }

  const headerRow = cursor;
  for (const [index, column] of table.columns.entries()) {
    const cell = sheet.getCell(headerRow, index + 1);
    cell.value = column;
    cell.font = { size: 9, bold: true, color: { argb: INK } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TINT } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
  }

  const lastRowIndex = table.rows.length - 1;
  for (const [rowIndex, values] of table.rows.entries()) {
    const target = headerRow + 1 + rowIndex;
    const isTotals = table.emphasizeLastRow && rowIndex === lastRowIndex;

    for (const [index, spec] of values.entries()) {
      const cell = sheet.getCell(target, index + 1);

      // A native value is the whole reason to hand someone a workbook: it can
      // be summed, sorted and charted. Text is the fallback, not the default.
      if (spec.value !== undefined) {
        cell.value = spec.value;
        if (spec.numFmt) cell.numFmt = spec.numFmt;
        cell.alignment = { horizontal: spec.align };
      } else {
        cell.value = spec.text;
        cell.alignment = { horizontal: spec.align, wrapText: true, vertical: 'top' };
      }

      cell.font = { size: 9, bold: isTotals, color: { argb: INK } };
      cell.border = { top: THIN_BORDER, left: THIN_BORDER, bottom: THIN_BORDER, right: THIN_BORDER };
      if (isTotals) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TINT } };
    }
  }

  let nextRow = headerRow + table.rows.length + 1;

  // Immediately under the grid, in the sheet itself rather than a comment or a
  // header: this travels with the file when someone copies the tab, mails it
  // on, or prints it.
  if (table.scope) {
    const cell = sheet.getCell(nextRow, 1);
    cell.value = table.scope;
    cell.font = { size: 8, italic: true, color: { argb: MUTED } };
    sheet.mergeCells(nextRow, 1, nextRow, table.columns.length);
    nextRow += 1;
  }

  return {
    nextRow: nextRow + 1,
    headerRow,
    headerColumns: table.columns.length,
  };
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
  cell.font = { size: 8, color: { argb: MUTED } };
}

/**
 * Widest column count any table needs, floored so a prose-only document still
 * has room for its merged banners.
 */
function sheetWidth(spec: DocumentSpec, data: RenderTable | null): number {
  const widest = spec.blocks.reduce(
    (max, block) => (block.type === 'table' ? Math.max(max, block.columns.length) : max),
    data?.columns.length ?? 0,
  );
  return Math.min(Math.max(widest, MIN_SHEET_WIDTH), MAX_SHEET_WIDTH);
}

/** Sizes each column to its own longest *unmerged* value. */
function autoSizeColumns(sheet: Worksheet, width: number): void {
  for (let column = 1; column <= width; column += 1) {
    let longest = MIN_COLUMN_WIDTH;
    sheet.getColumn(column).eachCell({ includeEmpty: false }, (cell) => {
      // Merged banners span the sheet; letting them drive width would blow
      // every column out to the length of a paragraph.
      if (cell.isMerged) return;
      longest = Math.max(longest, displayLength(cell.value) + 3);
    });
    sheet.getColumn(column).width = Math.min(longest, MAX_COLUMN_WIDTH);
  }
}

/**
 * Roughly how wide a cell reads on screen.
 *
 * Only strings and numbers are ever written here, but exceljs types a cell as
 * anything it can hold — dates, formulas, rich text — and blindly stringifying
 * one of those would size the column to "[object Object]".
 */
function displayLength(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).length;
  // A date cell shows as its number format, never as its ISO string.
  if (value instanceof Date) return 10;
  return 0;
}

/** ~9 characters per default-width column, at 15pt per wrapped line. */
function estimateHeight(text: string, width: number): number {
  const perLine = Math.max(width * 9, 20);
  const lines = Math.ceil(text.length / perLine);
  return Math.min(Math.max(lines, 1) * 15, 300);
}

/** Excel rejects []:*?/\ in tab names and truncates past 31 characters. */
function toSheetName(title: string): string {
  const cleaned = title.replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, SHEET_NAME_MAX) || 'Document';
}

function formatStamp(date: Date): string {
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
