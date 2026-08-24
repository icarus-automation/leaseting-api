import { fixtureResult, fixtureRow } from '../data/dataset-fixture';
import { fromDataset, fromTableBlock, parseNumericCell, scopeLine } from './render-table';

describe('parseNumericCell', () => {
  it('reads a peso amount as a number with a currency format', () => {
    expect(parseNumericCell('₱12,500.00')).toEqual({ value: 12500, numFmt: '₱#,##0.00' });
  });

  it('accepts the plain P prefix used in SMS and receipts', () => {
    expect(parseNumericCell('P 1,240.50')).toEqual({ value: 1240.5, numFmt: '₱#,##0.00' });
  });

  it('reads accounting parentheses as negative', () => {
    expect(parseNumericCell('(1,200.00)')).toEqual({ value: -1200, numFmt: '#,##0.00' });
  });

  it('scales a percentage the way Excel stores one', () => {
    expect(parseNumericCell('88.5%')).toEqual({ value: 0.885, numFmt: '0.00%' });
  });

  it('keeps whole numbers free of decimal padding', () => {
    expect(parseNumericCell('1,204')).toEqual({ value: 1204, numFmt: '#,##0' });
  });

  it('handles a leading minus', () => {
    expect(parseNumericCell('-450.25')).toEqual({ value: -450.25, numFmt: '#,##0.00' });
  });

  it.each([
    ['—', 'an em-dash placeholder'],
    ['', 'an empty cell'],
    ['   ', 'whitespace'],
    ['N/A', 'a written non-value'],
    ['4B', 'a unit number'],
    ['P12A', 'a product code that merely starts with P'],
    ['2026-08-15', 'a date'],
    ['12,50,000', 'digit grouping we do not recognise'],
  ])('leaves %p as text (%s)', (raw) => {
    expect(parseNumericCell(raw)).toBeNull();
  });

  it('never turns a value into a different number', () => {
    // The guard that matters: anything ambiguous must stay text rather than
    // become a figure the user did not write.
    for (const raw of ['1.2.3', '12abc', '$-', '%']) {
      expect(parseNumericCell(raw)).toBeNull();
    }
  });
});

describe('fromDataset', () => {
  it('renders the columns the model asked for, in that order', () => {
    const table = fromDataset(fixtureResult([fixtureRow()]), ['balance', 'tenantName']);
    expect(table.columns).toEqual(['Balance', 'Tenant']);
  });

  it('drops a column id the model invented rather than printing a blank one', () => {
    const table = fromDataset(fixtureResult([fixtureRow()]), ['tenantName', 'nonsense']);
    expect(table.columns).toEqual(['Tenant']);
  });

  it("falls back to the dataset's own columns when none were chosen", () => {
    const table = fromDataset(fixtureResult([fixtureRow()]), []);
    expect(table.columns).toEqual(['Tenant', 'Due Date', 'Balance']);
  });

  it('carries native values through, which is the whole point of a workbook', () => {
    const table = fromDataset(fixtureResult([fixtureRow()]), ['balance', 'dueDate']);
    expect(table.rows[0][0]).toMatchObject({
      text: '₱12,500.00',
      value: 12500,
      numFmt: '₱#,##0.00',
      align: 'right',
    });
    expect(table.rows[0][1].value).toBeInstanceOf(Date);
  });

  it('totals the money columns itself and marks the row', () => {
    const table = fromDataset(
      fixtureResult([fixtureRow(), fixtureRow({ balance: 7500 })]),
      ['tenantName', 'balance'],
    );
    expect(table.emphasizeLastRow).toBe(true);
    expect(table.rows).toHaveLength(3);
    expect(table.rows[2][0].text).toBe('Total');
    expect(table.rows[2][1]).toMatchObject({ text: '₱20,000.00', value: 20000 });
  });

  it('tops a spreadsheet up with every column the dataset has', () => {
    // The thin-workbook complaint: the model named two columns and the user
    // got a five-column file where eleven were available, then had to ask
    // again for the rest.
    const table = fromDataset(fixtureResult([fixtureRow()]), ['balance', 'tenantName'], {
      allColumns: true,
    });
    expect(table.columns).toEqual([
      'Balance',
      'Tenant',
      'Due Date',
      'Days Overdue',
      'Amount',
      'Share',
    ]);
  });

  it('keeps the chosen columns in front when it tops up', () => {
    const table = fromDataset(fixtureResult([fixtureRow()]), ['share'], { allColumns: true });
    expect(table.columns[0]).toBe('Share');
    expect(table.columns).toHaveLength(6);
  });

  it('never repeats a column that was already chosen', () => {
    const table = fromDataset(fixtureResult([fixtureRow()]), ['tenantName', 'balance'], {
      allColumns: true,
    });
    expect(new Set(table.columns).size).toBe(table.columns.length);
  });

  it('tops up from the defaults when the model named nothing', () => {
    const table = fromDataset(fixtureResult([fixtureRow()]), [], { allColumns: true });
    expect(table.columns.slice(0, 3)).toEqual(['Tenant', 'Due Date', 'Balance']);
    expect(table.columns).toHaveLength(6);
  });

  it('leaves a page tight, which is the whole reason the flag exists', () => {
    const table = fromDataset(fixtureResult([fixtureRow()]), ['balance', 'tenantName']);
    expect(table.columns).toEqual(['Balance', 'Tenant']);
  });

  it('leaves a lone row alone — a total under one figure is noise', () => {
    const table = fromDataset(fixtureResult([fixtureRow()]), ['tenantName', 'balance']);
    expect(table.emphasizeLastRow).toBe(false);
    expect(table.rows).toHaveLength(1);
  });

  it('adds no total when nothing on the row is money', () => {
    const table = fromDataset(
      fixtureResult([fixtureRow(), fixtureRow()]),
      ['tenantName', 'dueDate'],
    );
    expect(table.emphasizeLastRow).toBe(false);
    expect(table.rows).toHaveLength(2);
  });
});

describe('scopeLine', () => {
  it('leads with the count and says whether that is all of it', () => {
    expect(scopeLine(fixtureResult([fixtureRow(), fixtureRow()]))).toContain('2 rows, all of them');
  });

  it('says so plainly when the list was cut short', () => {
    const line = scopeLine(fixtureResult([fixtureRow()], true));
    expect(line).toContain('First 1 row; more matched');
    expect(line).not.toContain('all of them');
  });

  it('carries what the query actually filtered, verbatim', () => {
    // The whole point: this text comes from the query, never from the model,
    // so it cannot claim a filter that was not applied.
    const line = scopeLine(
      fixtureResult([fixtureRow()], false, ['tenants carrying a balance', 'as of Aug 21, 2026']),
    );
    expect(line).toBe('1 row, all of them · tenants carrying a balance · as of Aug 21, 2026');
  });

  it('still reads correctly when nothing matched', () => {
    expect(scopeLine(fixtureResult([], false, ['bills with a balance outstanding']))).toBe(
      '0 rows, all of them · bills with a balance outstanding',
    );
  });

  it('rides along on every dataset table', () => {
    const table = fromDataset(fixtureResult([fixtureRow()], false, ['test rows']), ['balance']);
    expect(table.scope).toContain('test rows');
  });
});

describe('fromTableBlock', () => {
  it('aligns a column of figures right and its labels left', () => {
    const table = fromTableBlock({
      type: 'table',
      columns: ['Unit', 'Amount'],
      rows: [
        ['4B', '₱12,500.00'],
        ['5A', '₱7,500.00'],
      ],
      emphasizeLastRow: false,
    });
    expect(table.rows[0][0].align).toBe('left');
    expect(table.rows[0][1]).toMatchObject({ value: 12500, align: 'right' });
  });

  it('keeps a column left-aligned when one cell in it is not a figure', () => {
    const table = fromTableBlock({
      type: 'table',
      columns: ['Amount'],
      rows: [['₱12,500.00'], ['to follow']],
      emphasizeLastRow: false,
    });
    expect(table.rows[0][0].align).toBe('left');
    // Still stored as a number: alignment is a column decision, parsing is not.
    expect(table.rows[0][0].value).toBe(12500);
  });
});
