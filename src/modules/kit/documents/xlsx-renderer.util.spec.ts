import { Workbook } from 'exceljs';

import type { DocumentSpec } from './document-spec';
import { fixtureRenderInput } from './render-fixture';
import { renderXlsx } from './xlsx-renderer.util';

async function readBack(input: Parameters<typeof renderXlsx>[0]) {
  const bytes = await renderXlsx(input);
  const workbook = new Workbook();
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  return workbook.worksheets[0];
}

type Sheet = Awaited<ReturnType<typeof readBack>>;

function allValues(sheet: Sheet): unknown[] {
  const values: unknown[] = [];
  sheet.eachRow((row) => row.eachCell((cell) => values.push(cell.value)));
  return values;
}

describe('renderXlsx', () => {
  // Rendered once and shared: every assertion below reads the same workbook,
  // and re-rendering per case is the whole cost of this suite.
  let sheet: Sheet;

  beforeAll(async () => {
    sheet = await readBack(fixtureRenderInput());
  }, 60000);

  it('writes the letterhead above the title and subtitle', () => {
    expect(sheet.name).toBe('Arrears as at August 2026');
    expect(sheet.getCell(1, 1).value).toBe('ACME REALTY');
    expect(sheet.getCell(5, 1).value).toBe('Arrears as at August 2026');
    expect(sheet.getCell(6, 1).value).toBe('Mabini Residences');
  });

  it('writes every block type, then the footer', () => {
    const values = allValues(sheet);

    expect(values).toContain('Summary');
    expect(values).toContain('•  First point');
    expect(values).toContain('1.  First step');
    expect(values).toContain('Tenant');
    expect(values).toContain('BILLS');
    // A level-3 heading is set in caps, matching the PDF.
    expect(values).toContain('DETAIL');
    expect(values).toContain('Prepared by A. Cruz · Aug 28, 2026, 6:00 PM');
  });

  it('writes dataset figures as numbers, and prints the provenance line', () => {
    const values = allValues(sheet);

    expect(values).toContain(1200);
    expect(values).toContain(800);
    expect(values).toContain('2 rows, all of them · Mabini Residences');
  });

  it('leaves a header too far down the sheet unfrozen', () => {
    expect(sheet.views[0].state).toBe('normal');
  });

  it('freezes and filters on a table near the top of the sheet', async () => {
    const spec: DocumentSpec = {
      title: 'Rent roll',
      reply: 'r',
      blocks: [{ type: 'dataset', columns: [] }],
    };
    const short = await readBack({ ...fixtureRenderInput(), spec });

    expect(short.views[0]).toMatchObject({ state: 'frozen', ySplit: 7 });
    // Read back as a range: the header row across both dataset columns.
    expect(short.autoFilter).toBe('A7:B7');
  }, 60000);
});
