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

function cellValues(sheet: Worksheet): unknown[] {
  const values: unknown[] = [];
  sheet.eachRow((row) => row.eachCell((cell) => values.push(cell.value)));
  return values;
}
