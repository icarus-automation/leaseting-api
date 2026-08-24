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

/**
 * Theme colours, resolved from the oklch tokens in the frontend's
 * `src/styles.css`. Hard-coded here on purpose: a PDF has no cascade to read
 * them from, and a generated document that drifts from the app's blue looks
 * like it came from somewhere else. Update alongside `--primary` if that moves.
 */
const INK = '#07090C';
const MUTED = '#6E7279';
const PRIMARY = '#2C5DBD';
const BORDER = '#D5D7DB';
const TINT = '#EFF5FF';

const PAGE_MARGIN = 48;
/** A4 width (595.28pt) less both margins — canvas nodes need a real number. */
const CONTENT_WIDTH = 595.28 - PAGE_MARGIN * 2;
/** Columns of figures read better at a fixed width than fighting over `*`. */
const NUMERIC_COLUMN_WIDTH = 70;
/**
 * Cell padding and rules, which pdfmake adds *outside* the widths it is given.
 *
 * Must match TABLE_LAYOUT below. Leaving it out is what pushed a six-column
 * table off the right edge of the page: the widths summed to exactly the
 * content width, and then 14pt of padding per column was added on top.
 */
const CELL_PADDING_X = 14;
const V_LINE_WIDTH = 0.4;
/** Narrow enough for "4B", wide enough not to wrap it. */
const MIN_TEXT_COLUMN_WIDTH = 44;
/** Past this a column is long prose; more width buys nothing but empty page. */
const MAX_TEXT_WEIGHT = 45;

const FONT_DIR = resolve(dirname(require.resolve('pdfmake/fonts/Roboto.js')), 'Roboto') + sep;

pdfMake.setFonts(robotoFonts as never);
// The document definition is assembled from model output. Neither policy is
// reachable through the spec as it stands — no block carries a URL or a path —
// but they are what guarantees that stays true if a block type ever gains an
// image, rather than leaving the process one schema change away from fetching
// an attacker-chosen URL or reading an arbitrary file off the box.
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
  /** The provenance line under a table — deliberately quieter than a note. */
  scope: { fontSize: 8, color: MUTED, italics: true },
};

/** Hairline grid in the border tone, with the header row underlined properly. */
const TABLE_LAYOUT: ContentTable['layout'] = {
  hLineWidth: (index, node) => (index === 0 || index === node.table.body.length ? 0.7 : 0.4),
  vLineWidth: () => 0.4,
  hLineColor: (index, node) =>
    index === 1 && node.table.headerRows ? '#A1A5AB' : BORDER,
  vLineColor: () => BORDER,
  paddingTop: () => 5,
  paddingBottom: () => 5,
  paddingLeft: () => 7,
  paddingRight: () => 7,
  fillColor: (rowIndex, node) => {
    if (rowIndex < (node.table.headerRows ?? 0)) return TINT;
    // Zebra only past the header, so the first data row never reads as one.
    return rowIndex % 2 === 0 ? '#FAFBFC' : null;
  },
};

export interface PdfRenderInput {
  spec: DocumentSpec;
  organizationName: string;
  /** Signed-in user; printed in the footer so a stray copy is traceable. */
  preparedBy: string;
  generatedAt: Date;
  /** Rows behind the spec's dataset block, already projected to columns. */
  data: RenderTable | null;
}

/** Renders the spec to PDF bytes. */
export async function renderPdf(input: PdfRenderInput): Promise<Buffer> {
  const created = pdfMake.createPdf(buildDefinition(input));
  return created.getBuffer();
}

function buildDefinition(input: PdfRenderInput): TDocumentDefinitions {
  const { spec, organizationName, preparedBy, generatedAt } = input;
  const stamp = formatStamp(generatedAt);

  return {
    pageSize: 'A4',
    pageMargins: [PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN, 54],
    defaultStyle: { font: 'Roboto', fontSize: 10, color: INK },
    styles: STYLES,
    info: { title: spec.title, author: organizationName, creator: 'Leaseting — Kit' },
    // Page 1 carries the letterhead in the body, so it only needs the running
    // head from page 2 on.
    header: (currentPage) =>
      currentPage === 1
        ? undefined
        : {
            margin: [PAGE_MARGIN, 22, PAGE_MARGIN, 0],
            columns: [
              { text: spec.title, style: 'runningHead' },
              { text: organizationName, style: 'runningHead', alignment: 'right' },
            ],
          },
    footer: (currentPage, pageCount) => ({
      margin: [PAGE_MARGIN, 14, PAGE_MARGIN, 0],
      columns: [
        { text: `Prepared by ${preparedBy} · ${stamp}`, style: 'runningHead' },
        {
          text: `Page ${currentPage} of ${pageCount}`,
          style: 'runningHead',
          alignment: 'right',
        },
      ],
    }),
    content: [
      ...letterhead(organizationName),
      { text: spec.title, style: 'title', margin: [0, 0, 0, spec.subtitle ? 3 : 12] },
      ...(spec.subtitle ? [{ text: spec.subtitle, style: 'subtitle', margin: [0, 0, 0, 12] } as Content] : []),
      ...spec.blocks.map((block) => renderBlock(block, input.data)),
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

function renderBlock(block: DocumentBlock, data: RenderTable | null): Content {
  switch (block.type) {
    case 'heading':
      return {
        text: block.level === 3 ? block.text.toUpperCase() : block.text,
        style: `h${block.level}`,
        margin: [0, block.level === 1 ? 14 : 10, 0, 5],
      };

    case 'paragraph':
      return { text: block.text, style: 'body', margin: [0, 0, 0, 8] };

    case 'bullets':
      return { ul: block.items, style: 'body', margin: [0, 0, 0, 8] };

    case 'numbered':
      return { ol: block.items, style: 'body', margin: [0, 0, 0, 8] };

    case 'fields':
      return {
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
      };

    case 'table':
      return renderTable(fromTableBlock(block));

    case 'dataset':
      // Null when retrieval came back empty-handed. The service drops the
      // block in that case, so this is only a belt against a spec that
      // reached the renderer unresolved.
      return data ? renderTable(data) : { text: '' };

    case 'note':
      return {
        margin: [0, 2, 0, 10],
        table: { widths: ['*'], body: [[{ text: block.text, style: 'note', margin: [4, 2, 2, 2] }]] },
        // Accent bar down the left edge only — the box reads as an aside
        // without a full border boxing it in.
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
      };

    case 'signature':
      return {
        margin: [0, 22, 0, 0],
        columnGap: 24,
        columns: block.items.map((item) => ({
          width: '*',
          stack: [
            { text: item.name ?? ' ', style: 'fieldValue', margin: [0, 0, 0, 3] },
            rule(MUTED, 0.6, (CONTENT_WIDTH - 24 * (block.items.length - 1)) / block.items.length),
            { text: item.label, style: 'fieldLabel', margin: [0, 3, 0, 0] },
          ],
        })),
      };

    case 'divider':
      return { margin: [0, 8, 0, 12], stack: [rule(BORDER, 0.6)] };
  }
}

function renderTable(table: RenderTable): Content {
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

  const grid: Content = {
    margin: [0, 0, 0, table.scope ? 4 : 10],
    table: {
      headerRows: 1,
      // Repeat the header when a long table spills onto the next page.
      keepWithHeaderRows: 1,
      dontBreakRows: true,
      widths: columnWidths(table, numeric),
      body: [header, ...body],
    },
    layout: TABLE_LAYOUT,
  };

  // Directly under the rows it describes, not in a page footer: a reader who
  // acts on the table has already passed this line by the time it matters.
  const stack: Content[] = [
    ...(table.caption ? [{ text: table.caption, style: 'h3', margin: [0, 6, 0, 5] } as Content] : []),
    grid,
    ...(table.scope ? [{ text: table.scope, style: 'scope', margin: [0, 0, 0, 10] } as Content] : []),
  ];

  return stack.length === 1 ? grid : { stack };
}

/** Alignment is decided per column upstream; this reads it back for the header. */
function numericColumns(table: RenderTable): boolean[] {
  return table.columns.map(
    (_, index) => table.rows.length > 0 && table.rows.every((row) => row[index]?.align === 'right'),
  );
}

/**
 * Figures get a fixed width; text columns split what is left in proportion to
 * how much text they actually hold.
 *
 * An even split is what `'*'` would give, and it is wrong in the common case:
 * a "Unit" column of "4B" and a "Tenant" column of full names are not worth
 * the same page. Sharing by content keeps names on one line and stops a table
 * running to three times the pages it needs.
 *
 * Widths are explicit numbers rather than `'auto'` so the total can never
 * exceed the page, whatever ends up in the cells.
 */
function columnWidths(table: RenderTable, numeric: boolean[]): (string | number)[] {
  const textIndexes = numeric.flatMap((isNumeric, index) => (isNumeric ? [] : [index]));
  const available = gridWidth(numeric.length) - numeric.filter(Boolean).length * NUMERIC_COLUMN_WIDTH;

  // A table that is almost all figures, or one too narrow to give text columns
  // a usable share — an even split is the honest fallback for both.
  if (textIndexes.length === 0 || available < textIndexes.length * MIN_TEXT_COLUMN_WIDTH) {
    return numeric.map(() => '*');
  }

  const weights = new Map(
    textIndexes.map((index) => [index, Math.min(longestCell(table, index), MAX_TEXT_WEIGHT)]),
  );
  const totalWeight = [...weights.values()].reduce((sum, weight) => sum + weight, 0) || 1;

  // Floor every text column first, then share only the surplus by weight, so
  // a narrow column stays readable instead of being squeezed to nothing.
  const surplus = available - textIndexes.length * MIN_TEXT_COLUMN_WIDTH;
  return numeric.map((isNumeric, index) =>
    isNumeric
      ? NUMERIC_COLUMN_WIDTH
      : MIN_TEXT_COLUMN_WIDTH + (surplus * (weights.get(index) ?? 1)) / totalWeight,
  );
}

/**
 * What is actually left for cell *content* once the grid takes its share.
 *
 * pdfmake treats `widths` as content widths and adds padding and rules around
 * them, so the page budget has to be reduced before anything is distributed —
 * otherwise every table is over by 14pt per column and the last one is clipped.
 */
function gridWidth(columns: number): number {
  return CONTENT_WIDTH - columns * CELL_PADDING_X - (columns + 1) * V_LINE_WIDTH;
}

/** Longest value in a column, header included — the width it wants. */
function longestCell(table: RenderTable, index: number): number {
  return table.rows.reduce(
    (longest, row) => Math.max(longest, row[index]?.text.length ?? 0),
    table.columns[index]?.length ?? 0,
  );
}

function rule(color: string, lineWidth: number, width = CONTENT_WIDTH): Content {
  return { canvas: [{ type: 'line', x1: 0, y1: 0, x2: width, y2: 0, lineWidth, lineColor: color }] };
}

/** Manila time — the only clock the people reading this are on. */
function formatStamp(date: Date): string {
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
