import { dirname, resolve, sep } from 'node:path';

import pdfMake from 'pdfmake';
import robotoFonts from 'pdfmake/fonts/Roboto.js';
import type {
  Content,
  ContentTable,
  Style,
  TDocumentDefinitions,
  TableCell,
} from 'pdfmake/interfaces';

import { COMPANY_ADDRESS, COMPANY_CONTACT } from '../../../common/constants/letterhead.const';
import type { DocumentBlock, DocumentSpec } from './document-spec';
import { type RenderTable, fromTableBlock } from './render-table';
import {
  BORDER,
  HEADER_RULE,
  INK,
  MUTED,
  PRIMARY,
  TINT,
  ZEBRA,
  formatStamp,
} from './render-theme.const';

const PAGE_MARGIN = 48;
const FOOTER_MARGIN = 54;
const CONTENT_WIDTH = 595.28 - PAGE_MARGIN * 2;
const NUMERIC_COLUMN_WIDTH = 70;
const CELL_PADDING_X = 14;
const V_LINE_WIDTH = 0.4;
const MIN_TEXT_COLUMN_WIDTH = 44;
const MAX_TEXT_WEIGHT = 45;
const SIGNATURE_GUTTER = 24;
const SUBHEAD_LEVEL = 3;

const FONT_DIR = resolve(dirname(require.resolve('pdfmake/fonts/Roboto.js')), 'Roboto') + sep;

pdfMake.setFonts(robotoFonts as never);
pdfMake.setUrlAccessPolicy(() => false);
pdfMake.setLocalAccessPolicy((path) => resolve(path).startsWith(FONT_DIR));

const STYLES: Record<string, Style> = {
  letterhead: { fontSize: 15, bold: true, color: PRIMARY, characterSpacing: 0.3 },
  letterheadMeta: { fontSize: 8, color: MUTED, lineHeight: 1.25 },
  title: { fontSize: 19, bold: true, color: INK, lineHeight: 1.15 },
  subtitle: { fontSize: 10.5, color: MUTED, lineHeight: 1.3 },
  h1: { fontSize: 13, bold: true, color: INK },
  h2: { fontSize: 11.5, bold: true, color: INK },
  h3: { fontSize: 10, bold: true, color: MUTED, characterSpacing: 0.4 },
  body: { fontSize: 10, color: INK, lineHeight: 1.4 },
  tableHeader: { fontSize: 9, bold: true, color: INK },
  tableCell: { fontSize: 9, color: INK },
  fieldLabel: { fontSize: 9, bold: true, color: MUTED },
  fieldValue: { fontSize: 9.5, color: INK },
  note: { fontSize: 9.5, color: INK, lineHeight: 1.35 },
  runningHead: { fontSize: 8, color: MUTED },
  scope: { fontSize: 8, color: MUTED, italics: true },
};

const TABLE_LAYOUT: ContentTable['layout'] = {
  hLineWidth: (index, node) => (index === 0 || index === node.table.body.length ? 0.7 : 0.4),
  vLineWidth: () => V_LINE_WIDTH,
  hLineColor: (index, node) => (index === 1 && node.table.headerRows ? HEADER_RULE : BORDER),
  vLineColor: () => BORDER,
  paddingTop: () => 5,
  paddingBottom: () => 5,
  paddingLeft: () => CELL_PADDING_X / 2,
  paddingRight: () => CELL_PADDING_X / 2,
  fillColor: (rowIndex, node) => {
    if (rowIndex < (node.table.headerRows ?? 0)) return TINT;
    return rowIndex % 2 === 0 ? ZEBRA : null;
  },
};

export interface PdfRenderInput {
  spec: DocumentSpec;
  organizationName: string;
  preparedBy: string;
  generatedAt: Date;
  data: RenderTable | null;
}

export async function renderPdf(input: PdfRenderInput): Promise<Buffer> {
  const created = pdfMake.createPdf(buildDefinition(input));
  return created.getBuffer();
}

function buildDefinition(input: PdfRenderInput): TDocumentDefinitions {
  const { spec, organizationName, preparedBy, generatedAt } = input;

  return {
    pageSize: 'A4',
    pageMargins: [PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN, FOOTER_MARGIN],
    defaultStyle: { font: 'Roboto', fontSize: 10, color: INK },
    styles: STYLES,
    info: { title: spec.title, author: organizationName, creator: 'Leaseting — Kit' },
    header: (currentPage) => runningHead(currentPage, spec.title, organizationName),
    footer: (currentPage, pageCount) =>
      pageFooter(currentPage, pageCount, preparedBy, formatStamp(generatedAt)),
    content: [
      ...letterhead(organizationName),
      ...titleBlock(spec),
      ...spec.blocks.map((block) => renderBlock(block, input.data)),
    ],
  };
}

function runningHead(currentPage: number, title: string, organizationName: string): Content | undefined {
  if (currentPage === 1) return undefined;
  return {
    margin: [PAGE_MARGIN, 22, PAGE_MARGIN, 0],
    columns: [
      { text: title, style: 'runningHead' },
      { text: organizationName, style: 'runningHead', alignment: 'right' },
    ],
  };
}

function pageFooter(
  currentPage: number,
  pageCount: number,
  preparedBy: string,
  stamp: string,
): Content {
  return {
    margin: [PAGE_MARGIN, 14, PAGE_MARGIN, 0],
    columns: [
      { text: `Prepared by ${preparedBy} · ${stamp}`, style: 'runningHead' },
      { text: `Page ${currentPage} of ${pageCount}`, style: 'runningHead', alignment: 'right' },
    ],
  };
}

function letterhead(organizationName: string): Content[] {
  return [
    { text: organizationName.toUpperCase(), style: 'letterhead' },
    { text: `${COMPANY_ADDRESS}\n${COMPANY_CONTACT}`, style: 'letterheadMeta', margin: [0, 2, 0, 8] },
    rule(PRIMARY, 1.2),
    { text: '', margin: [0, 0, 0, 14] },
  ];
}

function titleBlock(spec: DocumentSpec): Content[] {
  const title: Content = {
    text: spec.title,
    style: 'title',
    margin: [0, 0, 0, spec.subtitle ? 3 : 12],
  };
  if (!spec.subtitle) return [title];
  return [title, { text: spec.subtitle, style: 'subtitle', margin: [0, 0, 0, 12] }];
}

const BLOCK_RENDERERS: {
  [Type in DocumentBlock['type']]: (
    block: Extract<DocumentBlock, { type: Type }>,
    data: RenderTable | null,
  ) => Content;
} = {
  heading: (block) => ({
    text: block.level === SUBHEAD_LEVEL ? block.text.toUpperCase() : block.text,
    style: `h${block.level}`,
    margin: [0, block.level === 1 ? 14 : 10, 0, 5],
  }),

  paragraph: (block) => ({ text: block.text, style: 'body', margin: [0, 0, 0, 8] }),

  bullets: (block) => ({ ul: [...block.items], style: 'body', margin: [0, 0, 0, 8] }),

  numbered: (block) => ({ ol: [...block.items], style: 'body', margin: [0, 0, 0, 8] }),

  fields: (block) => ({
    margin: [0, 0, 0, 10],
    table: {
      widths: ['auto', '*'],
      body: block.items.map((item) => [
        { text: item.label, style: 'fieldLabel' },
        { text: item.value, style: 'fieldValue' },
      ]),
    },
    layout: {
      defaultBorder: false,
      paddingTop: () => 2,
      paddingBottom: () => 2,
      paddingLeft: () => 0,
      paddingRight: () => 12,
    },
  }),

  table: (block) => renderTable(fromTableBlock(block)),

  dataset: (_block, data) => (data ? renderTable(data) : { text: '' }),

  note: (block) => ({
    margin: [0, 2, 0, 10],
    table: { widths: ['*'], body: [[{ text: block.text, style: 'note', margin: [4, 2, 2, 2] }]] },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (index) => (index === 0 ? 2.5 : 0),
      vLineColor: () => PRIMARY,
      paddingTop: () => 6,
      paddingBottom: () => 6,
      paddingLeft: () => 8,
      paddingRight: () => 8,
      fillColor: () => TINT,
    },
  }),

  signature: (block) => ({
    margin: [0, 22, 0, 0],
    columnGap: SIGNATURE_GUTTER,
    columns: block.items.map((item) => ({
      width: '*',
      stack: [
        { text: item.name ?? ' ', style: 'fieldValue', margin: [0, 0, 0, 3] },
        rule(MUTED, 0.6, signatureRuleWidth(block.items.length)),
        { text: item.label, style: 'fieldLabel', margin: [0, 3, 0, 0] },
      ],
    })),
  }),

  divider: () => ({ margin: [0, 8, 0, 12], stack: [rule(BORDER, 0.6)] }),
};

function renderBlock(block: DocumentBlock, data: RenderTable | null): Content {
  const render: (block: never, data: RenderTable | null) => Content = BLOCK_RENDERERS[block.type];
  return render(block as never, data);
}

function signatureRuleWidth(columns: number): number {
  return (CONTENT_WIDTH - SIGNATURE_GUTTER * (columns - 1)) / columns;
}

function renderTable(table: RenderTable): Content {
  const grid = tableGrid(table);

  const stack: Content[] = [
    ...(table.caption ? [{ text: table.caption, style: 'h3', margin: [0, 6, 0, 5] } as Content] : []),
    grid,
    ...(table.scope ? [{ text: table.scope, style: 'scope', margin: [0, 0, 0, 10] } as Content] : []),
  ];

  return stack.length === 1 ? grid : { stack };
}

function tableGrid(table: RenderTable): Content {
  const numeric = numericColumns(table);
  const lastRowIndex = table.rows.length - 1;

  const header: TableCell[] = table.columns.map((column, index) => ({
    text: column,
    style: 'tableHeader',
    alignment: numeric[index] ? 'right' : 'left',
  }));

  const body: TableCell[][] = table.rows.map((row, rowIndex) =>
    row.map((cell) => ({
      text: cell.text,
      style: 'tableCell',
      alignment: cell.align,
      bold: table.emphasizeLastRow && rowIndex === lastRowIndex,
    })),
  );

  return {
    margin: [0, 0, 0, table.scope ? 4 : 10],
    table: {
      headerRows: 1,
      keepWithHeaderRows: 1,
      dontBreakRows: true,
      widths: columnWidths(table, numeric),
      body: [header, ...body],
    },
    layout: TABLE_LAYOUT,
  };
}

function numericColumns(table: RenderTable): boolean[] {
  return table.columns.map(
    (_, index) => table.rows.length > 0 && table.rows.every((row) => row[index]?.align === 'right'),
  );
}

function columnWidths(table: RenderTable, numeric: boolean[]): (string | number)[] {
  const textIndexes = numeric.flatMap((isNumeric, index) => (isNumeric ? [] : [index]));
  const available = gridWidth(numeric.length) - numeric.filter(Boolean).length * NUMERIC_COLUMN_WIDTH;

  if (textIndexes.length === 0 || available < textIndexes.length * MIN_TEXT_COLUMN_WIDTH) {
    return numeric.map(() => '*');
  }

  const weights = new Map(
    textIndexes.map((index) => [index, Math.min(longestCell(table, index), MAX_TEXT_WEIGHT)]),
  );
  const totalWeight = [...weights.values()].reduce((sum, weight) => sum + weight, 0) || 1;

  const surplus = available - textIndexes.length * MIN_TEXT_COLUMN_WIDTH;
  return numeric.map((isNumeric, index) =>
    isNumeric
      ? NUMERIC_COLUMN_WIDTH
      : MIN_TEXT_COLUMN_WIDTH + (surplus * (weights.get(index) ?? 1)) / totalWeight,
  );
}

function gridWidth(columns: number): number {
  return CONTENT_WIDTH - columns * CELL_PADDING_X - (columns + 1) * V_LINE_WIDTH;
}

function longestCell(table: RenderTable, index: number): number {
  return table.rows.reduce(
    (longest, row) => Math.max(longest, row[index]?.text.length ?? 0),
    table.columns[index]?.length ?? 0,
  );
}

function rule(color: string, lineWidth: number, width = CONTENT_WIDTH): Content {
  return { canvas: [{ type: 'line', x1: 0, y1: 0, x2: width, y2: 0, lineWidth, lineColor: color }] };
}
