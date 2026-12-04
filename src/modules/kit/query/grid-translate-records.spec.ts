import { BillType, ChargeItemSystemKey } from '@prisma/client';

import { gridGrammar } from './grid-catalog';
import { filterPrompt } from './grid-query.prompt';
import type { GridReferences } from './grid-query.types';

const references: GridReferences = {
  properties: [
    { id: 'p-1', name: 'Mabini Residences', city: 'Manila' },
    { id: 'p-2', name: 'Rizal Heights', city: 'Quezon City' },
  ],
  charges: [
    { name: 'Late fee', systemKey: ChargeItemSystemKey.LATE_FEE },
    { name: 'Key Deposit', systemKey: null },
  ],
};

function chipText(chips: { label: string; value: string }[]): string[] {
  return chips.map((chip) => `${chip.label}: ${chip.value}`);
}

describe('bills grammar — charges', () => {
  const grammar = gridGrammar('bills');

  it('spells a charge the way the organization does', () => {
    const result = grammar.translate({ charge: 'late fees' }, references);
    expect(result.filters).toEqual({ charge: 'Late fee' });
    expect(result.chips).toEqual([{ key: 'charge', label: 'Charge', value: 'Late fee' }]);
  });

  it('keeps an unknown charge as typed, since old bills keep old names', () => {
    expect(grammar.translate({ charge: 'Aircon cleaning' }, references).filters).toEqual({
      charge: 'Aircon cleaning',
    });
  });
});

describe('statements of account grammar', () => {
  const grammar = gridGrammar('soa');

  it('joins the tenant and SOA number into one search', () => {
    const result = grammar.translate(
      { resident: 'santos', soaNo: 'SOA-2026-0012', smsStatus: 'FAILED', property: 'rizal' },
      references,
    );
    expect(result.filters).toEqual({ q: 'santos SOA-2026-0012', propertyId: 'p-2', smsStatus: 'FAILED' });
    expect(chipText(result.chips)).toEqual([
      'Tenant: santos',
      'SOA no.: SOA-2026-0012',
      'Property: Rizal Heights',
      'SMS: Text failed',
    ]);
  });

  it('ignores an SMS status it does not know', () => {
    expect(grammar.translate({ smsStatus: 'BOUNCED' }, references).filters).toEqual({});
  });
});

describe('audit log grammar', () => {
  const grammar = gridGrammar('audit-events');

  it('maps who, what and when onto the audit route parameters', () => {
    const result = grammar.translate(
      { area: 'leases', actor: 'Maria', target: 'santos', from: '2026-08-01', to: '2026-08-31' },
      references,
    );
    expect(result.filters).toEqual({
      area: 'leases',
      actor: 'Maria',
      q: 'santos',
      from: '2026-08-01',
      to: '2026-08-31',
    });
    expect(result.chips.map((chip) => chip.label)).toEqual(['Area', 'Changed by', 'About', 'When']);
  });

  it('maps a void and a rate question onto the audit route', () => {
    const voided = grammar.translate(
      { area: 'payments', action: 'PAYMENT_VOIDED', actor: 'Maria', from: '2026-08-23', to: '2026-08-23' },
      references,
    );
    expect(voided.filters).toEqual({
      area: 'payments',
      action: 'PAYMENT_VOIDED',
      actor: 'Maria',
      from: '2026-08-23',
      to: '2026-08-23',
    });
    expect(chipText(voided.chips)).toEqual([
      'Area: Payments',
      'Action: Payment voided',
      'Changed by: Maria',
      'When: 23 Aug 2026 to 23 Aug 2026',
    ]);

    expect(grammar.translate({ area: 'settings', target: 'hourly rate' }, references).filters).toEqual({
      area: 'settings',
      q: 'hourly rate',
    });
    expect(grammar.translate({ area: 'team', target: 'permission' }, references).filters).toEqual({
      area: 'team',
      q: 'permission',
    });
  });

  it('drops an action the audit log does not have', () => {
    expect(grammar.translate({ action: 'NOT_AN_ACTION' }, references).filters).toEqual({});
  });

  it('tells the model that a why question still narrows the audit log', () => {
    const prompt = filterPrompt(grammar, '2026-08-24');
    expect(prompt).toContain('why the hourly rate of car in parking pass is 20 per hour?');
    expect(prompt).toContain('why or how question still');
    expect(prompt).toContain('PAYMENT_VOIDED');
    expect(prompt).toContain('A role or permission edit is team');
    expect(prompt).toContain('not parking');
  });
});

describe('work orders grammar', () => {
  const grammar = gridGrammar('maintenance-requests');

  it('maps search, status and filing window', () => {
    const result = grammar.translate({ search: 'leak', status: 'IN_PROGRESS', createdFrom: '2026-08-01' }, references);
    expect(result.filters).toEqual({ q: 'leak', status: 'IN_PROGRESS', createdFrom: '2026-08-01' });
    expect(chipText(result.chips)).toEqual(['Search: leak', 'Status: In progress', 'Filed from: 1 Aug 2026']);
  });
});

describe('payment submissions grammar', () => {
  const grammar = gridGrammar('payment-submissions');

  it('maps the review queue filters onto the route parameters', () => {
    const result = grammar.translate(
      { reference: 'gcash', status: 'PENDING_REVIEW', billType: BillType.RENT, amountMin: 5000, paidTo: '2026-08-31' },
      references,
    );
    expect(result.filters).toEqual({
      q: 'gcash',
      status: 'PENDING_REVIEW',
      billType: BillType.RENT,
      paidTo: '2026-08-31',
      amountMin: 5000,
    });
    expect(chipText(result.chips)).toEqual([
      'Reference: gcash',
      'Status: Waiting for review',
      'For: Rent',
      'Paid up to: 31 Aug 2026',
      'Amount from: ₱5,000',
    ]);
  });
});
