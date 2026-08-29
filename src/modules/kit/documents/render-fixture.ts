import type { DocumentSpec } from './document-spec';
import type { RenderTable } from './render-table';

/** A spec using every block type, so a renderer is exercised end to end. */
export function fixtureSpec(): DocumentSpec {
  return {
    title: 'Arrears as at August 2026',
    subtitle: 'Mabini Residences',
    reply: 'Here is the arrears list.',
    blocks: [
      { type: 'heading', text: 'Summary', level: 1 },
      { type: 'paragraph', text: 'The balances are listed below.' },
      { type: 'bullets', items: ['First point', 'Second point'] },
      { type: 'numbered', items: ['First step', 'Second step'] },
      {
        type: 'fields',
        items: [
          { label: 'Tenant', value: 'Santos' },
          { label: 'Unit', value: '4B' },
        ],
      },
      {
        type: 'table',
        caption: 'Bills',
        columns: ['Unit', 'Amount'],
        rows: [
          ['4B', '₱12,500.00'],
          ['5A', '(₱300.00)'],
        ],
        emphasizeLastRow: true,
      },
      { type: 'dataset', columns: [] },
      { type: 'note', text: 'Expenses are not tracked in Leaseting.' },
      {
        type: 'signature',
        items: [{ label: 'Prepared by', name: 'A. Cruz' }, { label: 'Received by' }],
      },
      { type: 'divider' },
      { type: 'heading', text: 'Detail', level: 3 },
    ],
  };
}

/** The rows the dataset block stands in for. */
export function fixtureTable(): RenderTable {
  return {
    columns: ['Tenant', 'Balance'],
    rows: [
      [
        { text: 'Santos', align: 'left' },
        { text: '₱1,200.00', value: 1200, numFmt: '₱#,##0.00', align: 'right' },
      ],
      [
        { text: 'Reyes', align: 'left' },
        { text: '₱800.00', value: 800, numFmt: '₱#,##0.00', align: 'right' },
      ],
    ],
    emphasizeLastRow: false,
    scope: '2 rows, all of them · Mabini Residences',
  };
}

/** Everything a renderer needs around the spec. */
export function fixtureRenderInput() {
  return {
    spec: fixtureSpec(),
    data: fixtureTable(),
    organizationName: 'Acme Realty',
    preparedBy: 'A. Cruz',
    generatedAt: new Date('2026-08-28T10:00:00Z'),
  };
}
