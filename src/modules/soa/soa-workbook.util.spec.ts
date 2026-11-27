import { Workbook, Worksheet } from 'exceljs';

import { SoaWorkbookInput, buildSoaWorkbook } from './soa-workbook.util';

const baseInput: Omit<SoaWorkbookInput, 'lines'> = {
  organizationName: 'Lease Linq',
  soaNo: 'SOA-2026-0001',
  statementDate: '2026-08-22',
  propertyName: 'Sunset Residences',
  unitNo: 'B2',
  residentName: 'Mina Santos',
  totalDue: '7000.00',
  preparedBy: 'Ada Lovelace',
};

describe('buildSoaWorkbook', () => {
  it('renders the full monthly charge as indented rows below rent', async () => {
    const sheet = await renderedSheet({
      ...baseInput,
      lines: [
        {
          kind: 'flat',
          label: 'Rent',
          description: 'Rent due 2026-08-31',
          dueDate: '2026-08-31',
          netDue: '7000.00',
          breakdown: [
            { label: 'Monthly Rent', amount: '6500.00' },
            { label: 'Parking · Slot B2', amount: '1500.00' },
          ],
        },
      ],
    });

    expect(cellValues(sheet)).toEqual(
      expect.arrayContaining([
        'Full monthly charge (before payments)',
        'Monthly Rent',
        6500,
        'Parking · Slot B2',
        1500,
      ]),
    );
  });

  it('lists a utility bill line by line under its readings, in pesos, withholding as a minus', async () => {
    const sheet = await renderedSheet({
      ...baseInput,
      lines: [
        {
          kind: 'utility',
          label: 'Electricity',
          coveredPeriod: '2026-07-01 to 2026-07-31',
          previousReading: '520.00',
          presentReading: '590.00',
          consumed: '70.00',
          multiplier: '13',
          breakdown: [
            { label: 'Subtotal', amount: '910.00' },
            { label: 'Admin fee', amount: '91.00' },
            { label: 'VAT (12%)', amount: '120.12' },
            { label: 'Withholding (2%)', amount: '-18.20' },
            { label: 'Total', amount: '1102.92' },
          ],
          netDue: '1102.92',
        },
      ],
    });

    const values = cellValues(sheet);
    expect(values).toEqual(
      expect.arrayContaining(['RATE', 'NET DUE', 'Subtotal', 910, 'Admin fee', 91, 'VAT (12%)', 120.12, 'Withholding (2%)', -18.2, 'Total', 1102.92]),
    );
    expect(values).not.toContain('MULTIPLIER');

    const withholding = findCell(sheet, 'Withholding (2%)');
    const amount = sheet.getCell(withholding.row, 10);
    expect(amount.value).toBe(-18.2);
    expect(amount.numFmt).toBe('"₱"#,##0.00;-"₱"#,##0.00');
  });

  it('formats every money amount in pesos, and leaves readings and the rate as plain numbers', async () => {
    const sheet = await renderedSheet({
      ...baseInput,
      totalDue: '9102.92',
      lines: [
        {
          kind: 'flat',
          label: 'Rent',
          description: 'Rent due 2026-08-31',
          dueDate: '2026-08-31',
          netDue: '8000.00',
          breakdown: [{ label: 'Monthly Rent', amount: '8000.00' }],
        },
        {
          kind: 'utility',
          label: 'Water',
          coveredPeriod: '2026-07-01 to 2026-07-31',
          previousReading: '520.00',
          presentReading: '590.00',
          consumed: '70.00',
          multiplier: '13',
          breakdown: [
            { label: 'Subtotal', amount: '910.00' },
            { label: 'Total', amount: '910.00' },
            { label: 'Paid', amount: '-10.00' },
          ],
          netDue: '900.00',
        },
      ],
    });

    const moneyCells: { value: number; numFmt: string }[] = [];
    sheet.eachRow((row) =>
      row.eachCell((cell, colNo) => {
        if (colNo === 10 && typeof cell.value === 'number') moneyCells.push({ value: cell.value, numFmt: cell.numFmt });
      }),
    );
    expect(moneyCells.map((cell) => cell.value)).toEqual([8000, 8000, 900, 910, 910, -10, 9102.92]);
    expect(new Set(moneyCells.map((cell) => cell.numFmt))).toEqual(new Set(['"₱"#,##0.00;-"₱"#,##0.00']));

    const rate = sheet.getCell(findCell(sheet, 'RATE').row + 1, 9);
    expect(rate.value).toBe(13);
    expect(rate.numFmt ?? '').not.toContain('₱');
  });

  it('still renders historical flat lines that have no breakdown', async () => {
    const sheet = await renderedSheet({
      ...baseInput,
      lines: [
        {
          kind: 'flat',
          label: 'Rent',
          description: 'Rent due 2026-08-31',
          dueDate: '2026-08-31',
          netDue: '8000.00',
        },
      ],
    });

    expect(cellValues(sheet)).toContain('Rent due 2026-08-31');
    expect(cellValues(sheet)).not.toContain('Full monthly charge (before payments)');
  });
});

async function renderedSheet(input: SoaWorkbookInput): Promise<Worksheet> {
  const buffer = await buildSoaWorkbook(input);
  const workbook = new Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = workbook.getWorksheet('SOA');
  if (!sheet) throw new Error('SOA worksheet was not created');
  return sheet;
}

function findCell(sheet: Worksheet, value: string): { row: number; col: number } {
  let found: { row: number; col: number } | null = null;
  sheet.eachRow((row, rowNo) =>
    row.eachCell((cell, colNo) => {
      if (!found && cell.value === value) found = { row: rowNo, col: colNo };
    }),
  );
  if (!found) throw new Error(`No cell holds ${value}`);
  return found;
}

function cellValues(sheet: Worksheet): unknown[] {
  const values: unknown[] = [];
  sheet.eachRow((row) => row.eachCell((cell) => values.push(cell.value)));
  return values;
}
