import { Workbook, Worksheet } from 'exceljs';

import { COMPANY_ADDRESS, COMPANY_CONTACT } from '../../common/constants/letterhead.const';

const PAYMENT_NOTE =
  '1. Please make your payment on or before the due date. If payment is not received by that date, a penalty of 2% ' +
  'will be added to your bill in your next Statement of Account.';
const PAYMENT_OPTIONS_NOTE =
  '2. For payment options: BANK NAME — Account Name: [Company Name] — Account No.: 000-0-00000000-0. ' +
  'For cash payments, pay at the office and request an acknowledgement receipt.';
const RECEIPT_NOTE = '3. Please send a copy of your payment receipt to our staff or billing email.';

export interface SoaUtilityLine {
  kind: 'utility';
  label: string;
  coveredPeriod: string;
  previousReading: string;
  presentReading: string;
  consumed: string;
  multiplier: string;
  total: string;
  adminFeeRate: string;
  adminFee: string;
  vatRate: string;
  vat: string;
  whtRate: string;
  wht: string;
  netDue: string;
}

export interface SoaFlatLine {
  kind: 'flat';
  label: string;
  description: string;
  dueDate: string;
  netDue: string;
  /** Full monthly charge behind a rent bill; absent on historical snapshots. */
  breakdown?: { label: string; amount: string }[];
}

export type SoaLine = SoaUtilityLine | SoaFlatLine;

export interface SoaWorkbookInput {
  organizationName: string;
  soaNo: string;
  statementDate: string;
  propertyName: string;
  unitNo: string;
  tenantName: string;
  lines: SoaLine[];
  totalDue: string;
  preparedBy: string;
}

const SECTION_TINTS = ['FDE9D9', 'EBF1DE', 'DCE6F1'] as const;
const MONEY_FORMAT = '#,##0.00';
const MUTED_TEXT_COLOR = 'FF667085';
const LAST_COLUMN = 10; // A..J

/** Styled .xlsx mimicking the client's hand-made SOA. Returns the file bytes. */
export async function buildSoaWorkbook(input: SoaWorkbookInput): Promise<Buffer> {
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('SOA', {
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1 },
  });
  sheet.columns = [
    { width: 24 },
    { width: 12 },
    { width: 12 },
    { width: 12 },
    { width: 12 },
    { width: 13 },
    { width: 12 },
    { width: 12 },
    { width: 13 },
    { width: 14 },
  ];

  addHeaderBlock(sheet, input);

  let row = sheet.rowCount + 2;
  for (const [index, line] of input.lines.entries()) {
    row = line.kind === 'utility' ? addUtilitySection(sheet, row, line, index) : addFlatSection(sheet, row, line, index);
    row += 1; // breathing room between sections
  }

  addTotalRow(sheet, row, input.totalDue);
  addFooterBlock(sheet, row + 2, input.preparedBy);

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function addHeaderBlock(sheet: Worksheet, input: SoaWorkbookInput): void {
  const title = (rowNo: number, text: string, opts: { bold?: boolean; size?: number; color?: string }) => {
    sheet.mergeCells(rowNo, 1, rowNo, LAST_COLUMN);
    const cell = sheet.getCell(rowNo, 1);
    cell.value = text;
    cell.alignment = { horizontal: 'center' };
    cell.font = { bold: opts.bold ?? false, size: opts.size ?? 10, color: opts.color ? { argb: opts.color } : undefined };
  };

  title(1, input.organizationName.toUpperCase(), { bold: true, size: 14, color: 'FF1F6FC5' });
  title(2, COMPANY_ADDRESS, { size: 9 });
  title(3, COMPANY_CONTACT, { size: 9 });
  title(5, 'STATEMENT OF ACCOUNT', { bold: true, size: 12 });

  const meta: [string, string][] = [
    ['SOA No.:', input.soaNo],
    ['Bill Date:', input.statementDate],
    ['Property:', input.propertyName],
    ['Unit:', input.unitNo],
    ['Tenant:', input.tenantName],
  ];
  meta.forEach(([label, value], index) => {
    const rowNo = 7 + index;
    sheet.getCell(rowNo, 1).value = label;
    sheet.getCell(rowNo, 1).font = { bold: true, size: 9 };
    sheet.getCell(rowNo, 2).value = value;
    sheet.getCell(rowNo, 2).font = { size: 9 };
  });
}

function sectionTitle(sheet: Worksheet, rowNo: number, label: string, tint: string): void {
  sheet.mergeCells(rowNo, 1, rowNo, LAST_COLUMN);
  const cell = sheet.getCell(rowNo, 1);
  cell.value = label.toUpperCase();
  cell.alignment = { horizontal: 'center' };
  cell.font = { bold: true, size: 10 };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${tint}` } };
  borderRow(sheet, rowNo);
}

function addUtilitySection(sheet: Worksheet, startRow: number, line: SoaUtilityLine, index: number): number {
  const tint = SECTION_TINTS[index % SECTION_TINTS.length];
  sectionTitle(sheet, startRow, line.label, tint);

  const headerRow = startRow + 1;
  const headers = [
    'COVERED PERIOD',
    'PRESENT READING',
    'PREVIOUS READING',
    'CONSUMED',
    'MULTIPLIER',
    'TOTAL',
    `ADMIN FEE (${percentLabel(line.adminFeeRate)})`,
    `VAT (${percentLabel(line.vatRate)})`,
    `WHT (${percentLabel(line.whtRate)})`,
    'NET DUE',
  ];
  headers.forEach((header, column) => {
    const cell = sheet.getCell(headerRow, column + 1);
    cell.value = header;
    cell.font = { bold: true, size: 8.5 };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  borderRow(sheet, headerRow);

  const dataRow = headerRow + 1;
  const values: (string | number)[] = [
    line.coveredPeriod,
    Number(line.presentReading),
    Number(line.previousReading),
    Number(line.consumed),
    Number(line.multiplier),
    Number(line.total),
    Number(line.adminFee),
    Number(line.vat),
    Number(line.wht),
    Number(line.netDue),
  ];
  values.forEach((value, column) => {
    const cell = sheet.getCell(dataRow, column + 1);
    cell.value = value;
    cell.font = { size: 9, bold: column === values.length - 1 };
    cell.alignment = { horizontal: column === 0 ? 'left' : 'right' };
    if (typeof value === 'number' && column >= 5) cell.numFmt = MONEY_FORMAT;
  });
  borderRow(sheet, dataRow);
  return dataRow + 1;
}

function addFlatSection(sheet: Worksheet, startRow: number, line: SoaFlatLine, index: number): number {
  const tint = SECTION_TINTS[index % SECTION_TINTS.length];
  sectionTitle(sheet, startRow, line.label, tint);

  const headerRow = startRow + 1;
  sheet.mergeCells(headerRow, 1, headerRow, 7);
  sheet.getCell(headerRow, 1).value = 'DESCRIPTION';
  sheet.mergeCells(headerRow, 8, headerRow, 9);
  sheet.getCell(headerRow, 8).value = 'DUE DATE';
  sheet.getCell(headerRow, 10).value = 'NET DUE';
  for (const column of [1, 8, 10]) {
    const cell = sheet.getCell(headerRow, column);
    cell.font = { bold: true, size: 8.5 };
    cell.alignment = { horizontal: 'center' };
  }
  borderRow(sheet, headerRow);

  const dataRow = headerRow + 1;
  sheet.mergeCells(dataRow, 1, dataRow, 7);
  sheet.getCell(dataRow, 1).value = line.description;
  sheet.getCell(dataRow, 1).font = { size: 9 };
  sheet.mergeCells(dataRow, 8, dataRow, 9);
  sheet.getCell(dataRow, 8).value = line.dueDate;
  sheet.getCell(dataRow, 8).alignment = { horizontal: 'center' };
  sheet.getCell(dataRow, 8).font = { size: 9 };
  const amountCell = sheet.getCell(dataRow, 10);
  amountCell.value = Number(line.netDue);
  amountCell.numFmt = MONEY_FORMAT;
  amountCell.font = { size: 9, bold: true };
  amountCell.alignment = { horizontal: 'right' };
  borderRow(sheet, dataRow);
  return line.breakdown?.length
    ? addFlatBreakdown(sheet, dataRow + 1, line.breakdown)
    : dataRow + 1;
}

function addFlatBreakdown(
  sheet: Worksheet,
  startRow: number,
  breakdown: NonNullable<SoaFlatLine['breakdown']>,
): number {
  sheet.mergeCells(startRow, 1, startRow, LAST_COLUMN);
  const heading = sheet.getCell(startRow, 1);
  heading.value = 'Full monthly charge (before payments)';
  heading.font = { size: 8.5, italic: true, color: { argb: MUTED_TEXT_COLOR } };
  heading.alignment = { indent: 1 };

  breakdown.forEach((item, index) => {
    const rowNo = startRow + index + 1;
    sheet.mergeCells(rowNo, 1, rowNo, LAST_COLUMN - 1);
    const label = sheet.getCell(rowNo, 1);
    label.value = item.label;
    label.font = { size: 8.5, color: { argb: MUTED_TEXT_COLOR } };
    label.alignment = { indent: 2 };

    const amount = sheet.getCell(rowNo, LAST_COLUMN);
    amount.value = Number(item.amount);
    amount.numFmt = MONEY_FORMAT;
    amount.font = { size: 8.5, color: { argb: MUTED_TEXT_COLOR } };
    amount.alignment = { horizontal: 'right' };
  });

  return startRow + breakdown.length + 1;
}

function addTotalRow(sheet: Worksheet, rowNo: number, totalDue: string): void {
  sheet.mergeCells(rowNo, 7, rowNo, 9);
  const label = sheet.getCell(rowNo, 7);
  label.value = 'TOTAL NET DUE:';
  label.font = { bold: true, size: 10, color: { argb: 'FFC00000' } };
  label.alignment = { horizontal: 'right' };
  const value = sheet.getCell(rowNo, 10);
  value.value = Number(totalDue);
  value.numFmt = MONEY_FORMAT;
  value.font = { bold: true, size: 10, color: { argb: 'FFC00000' } };
  value.alignment = { horizontal: 'right' };
}

function addFooterBlock(sheet: Worksheet, startRow: number, preparedBy: string): void {
  const notes = ['NOTE:', PAYMENT_NOTE, PAYMENT_OPTIONS_NOTE, RECEIPT_NOTE];
  notes.forEach((note, index) => {
    const rowNo = startRow + index;
    sheet.mergeCells(rowNo, 1, rowNo, LAST_COLUMN);
    const cell = sheet.getCell(rowNo, 1);
    cell.value = note;
    cell.font = { size: 8.5, bold: index === 0 };
    cell.alignment = { wrapText: true, vertical: 'top' };
    if (index > 0) sheet.getRow(rowNo).height = 24;
  });

  const signatureRow = startRow + notes.length + 2;
  sheet.mergeCells(signatureRow, 2, signatureRow, 4);
  const name = sheet.getCell(signatureRow, 2);
  name.value = preparedBy.toUpperCase();
  name.alignment = { horizontal: 'center' };
  name.font = { size: 9, underline: true };
  sheet.mergeCells(signatureRow + 1, 2, signatureRow + 1, 4);
  const caption = sheet.getCell(signatureRow + 1, 2);
  caption.value = 'Prepared by';
  caption.alignment = { horizontal: 'center' };
  caption.font = { size: 8.5, italic: true };

  sheet.mergeCells(signatureRow, 6, signatureRow, 8);
  const receivedLine = sheet.getCell(signatureRow, 6);
  receivedLine.value = '____________________';
  receivedLine.alignment = { horizontal: 'center' };
  sheet.mergeCells(signatureRow + 1, 6, signatureRow + 1, 8);
  const receivedCaption = sheet.getCell(signatureRow + 1, 6);
  receivedCaption.value = 'Received by / Date';
  receivedCaption.alignment = { horizontal: 'center' };
  receivedCaption.font = { size: 8.5, italic: true };
}

function percentLabel(rate: string): string {
  const value = Number(rate) * 100;
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}

function borderRow(sheet: Worksheet, rowNo: number): void {
  for (let column = 1; column <= LAST_COLUMN; column += 1) {
    sheet.getCell(rowNo, column).border = {
      top: { style: 'thin' },
      left: { style: 'thin' },
      bottom: { style: 'thin' },
      right: { style: 'thin' },
    };
  }
}
