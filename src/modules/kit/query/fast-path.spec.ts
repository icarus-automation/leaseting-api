import { BillStatus, BillType } from '@prisma/client';

import { fastParse } from './fast-path';
import type { GridReferences } from './grid-query.types';

const references: GridReferences = {
  properties: [
    { id: 'p-1', name: 'Mabini Residences', city: 'Manila' },
    { id: 'p-2', name: 'Rizal Heights', city: 'Quezon City' },
  ],
};

const today = new Date('2026-08-24T00:00:00.000Z');

function parse(grid: 'tenants' | 'bills' | 'leases', text: string) {
  return fastParse(grid, text, references, today);
}

describe('fastParse — tenants', () => {
  it('reads the whole worked example without a model call', () => {
    const result = parse('tenants', 'Show me tenants in Mabini with unpaid water bills over ₱1,000');
    expect(result.residue).toEqual([]);
    // The phrase is kept as matched; resolving it to an id is translate's job,
    // so the keyword layer and the model layer resolve names the same way.
    expect(result.raw).toEqual({
      property: 'mabini',
      balanceMin: 1000,
      billType: BillType.WATER,
      hasBalance: true,
    });
  });

  it('separates lateness from merely unpaid', () => {
    expect(parse('tenants', 'who is overdue').raw).toEqual({
      overdueOnly: true,
      hasBalance: true,
    });
    expect(parse('tenants', 'who has an unpaid balance').raw).toEqual({ hasBalance: true });
  });

  it('matches a city as well as a property name', () => {
    expect(parse('tenants', 'tenants in Quezon City').raw).toEqual({ property: 'Quezon City' });
  });

  it('reads archived scope from the words people use for it', () => {
    expect(parse('tenants', 'former tenants').raw).toEqual({ scope: 'archived' });
  });

  it('leaves a ceiling it cannot express in the residue', () => {
    // The tenants grid has no upper bound on a balance. Silently dropping it
    // would answer a different question than the one asked.
    const result = parse('tenants', 'tenants owing less than 500');
    expect(result.residue.length).toBeGreaterThan(0);
  });

  it('refuses a sentence it only half understood', () => {
    const result = parse('tenants', 'tenants who keep complaining loudly about the noise');
    expect(result.residue).toContain('complaining');
  });

  it('reads a bare surname as a name search', () => {
    // This bar replaced a plain search box; "santos" has to keep working.
    expect(parse('tenants', 'santos').raw).toEqual({ name: 'santos' });
    expect(parse('tenants', 'dela cruz').raw).toEqual({ name: 'dela cruz' });
  });

  it('does not read leftover words as a name when a real filter was found', () => {
    // Guessing here would apply a filter the user never asked for, on top of
    // one they did — the case where a wrong answer looks most convincing.
    const result = parse('tenants', 'overdue tenants complaining loudly about noise');
    expect(result.raw).toEqual({ overdueOnly: true, hasBalance: true });
    expect(result.residue.length).toBeGreaterThan(0);
  });
});

describe('fastParse — bills', () => {
  it('reads status, type and an amount floor', () => {
    const result = parse('bills', 'unpaid water bills over 1k');
    expect(result.residue).toEqual([]);
    expect(result.raw).toEqual({
      status: BillStatus.UNPAID,
      type: BillType.WATER,
      amountMin: 1000,
    });
  });

  it('reads a ceiling, which this grid does have', () => {
    expect(parse('bills', 'rent under 5,000').raw).toEqual({
      type: BillType.RENT,
      amountMax: 5000,
    });
  });

  it('prefers overdue over a plain unpaid status', () => {
    expect(parse('bills', 'past due electricity').raw).toEqual({
      overdue: true,
      type: BillType.ELECTRICITY,
    });
  });

  it('reads local names for a utility', () => {
    expect(parse('bills', 'kuryente').raw).toEqual({ type: BillType.ELECTRICITY });
    expect(parse('bills', 'tubig').raw).toEqual({ type: BillType.WATER });
  });

  it('resolves a calendar month against today', () => {
    expect(parse('bills', 'bills due this month').raw).toEqual({
      dueFrom: '2026-08-01',
      dueTo: '2026-08-31',
    });
  });

  it('reads a month already past as the one coming', () => {
    // Asked in August, "due in March" is a question about next March.
    expect(parse('bills', 'bills due in March').raw).toEqual({
      dueFrom: '2027-03-01',
      dueTo: '2027-03-31',
    });
  });

  it('does not read "unpaid" as "paid"', () => {
    expect(parse('bills', 'unpaid').raw).toEqual({ status: BillStatus.UNPAID });
    expect(parse('bills', 'already paid').raw).toEqual({ status: BillStatus.PAID });
  });
});

describe('fastParse — leases', () => {
  it('reads an explicit horizon', () => {
    expect(parse('leases', 'leases expiring in the next 60 days').raw).toEqual({
      expiringInDays: 60,
    });
  });

  it('reads months as days', () => {
    expect(parse('leases', 'leases ending within 2 months').raw).toEqual({ expiringInDays: 60 });
  });

  it('falls back to a default horizon for a bare renewal question', () => {
    expect(parse('leases', 'which leases are expiring').raw).toEqual({ expiringInDays: 60 });
  });

  it('clamps a horizon beyond the grid maximum instead of failing', () => {
    expect(parse('leases', 'leases ending in the next 900 days').raw).toEqual({
      expiringInDays: 365,
    });
  });

  it('reads ended leases as inactive', () => {
    expect(parse('leases', 'terminated leases in Rizal Heights').raw).toEqual({
      active: false,
      property: 'Rizal Heights',
    });
  });
});

describe('fastParse — residue', () => {
  it('treats filler and the grid\'s own noun as empty', () => {
    expect(parse('bills', 'please show me all the unpaid bills').residue).toEqual([]);
  });

  it('reports nothing understood for an empty-handed sentence', () => {
    const result = parse('bills', 'anything interesting happening lately today');
    expect(Object.keys(result.raw)).toEqual([]);
    expect(result.residue).toContain('interesting');
  });
});
