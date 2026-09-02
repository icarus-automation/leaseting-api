import { BillType } from '@prisma/client';

import { gridGrammar } from './grid-catalog';
import type { GridReferences } from './grid-query.types';

const references: GridReferences = {
  properties: [
    { id: 'p-1', name: 'Mabini Residences', city: 'Manila' },
    { id: 'p-2', name: 'Rizal Heights', city: 'Quezon City' },
  ],
};

describe('tenants grammar', () => {
  const grammar = gridGrammar('tenants');

  it('resolves a partial property name to a real id', () => {
    const result = grammar.translate({ property: 'mabini' }, references);
    expect(result.filters).toEqual({ propertyId: 'p-1' });
    expect(result.chips).toEqual([
      { key: 'propertyId', label: 'Property', value: 'Mabini Residences' },
    ]);
  });

  it('reports an unknown property instead of returning everything', () => {
    // An invented id does not fail — it silently narrows the grid to nothing,
    // which reads as "nobody owes anything here" rather than as an error.
    const result = grammar.translate({ property: 'Bonifacio' }, references);
    expect(result.filters).toEqual({});
    expect(result.unresolved).toEqual(['no property matching "Bonifacio"']);
  });

  it('refuses to guess when a city covers more than one property', () => {
    const twoInOneCity: GridReferences = {
      properties: [
        { id: 'p-1', name: 'One', city: 'Manila' },
        { id: 'p-2', name: 'Two', city: 'Manila' },
      ],
    };
    expect(grammar.translate({ property: 'Manila' }, twoInOneCity).filters).toEqual({});
  });

  it('implies a balance filter from a bill type', () => {
    // Without this the list comes back a directory of everyone under a heading
    // promising arrears.
    const result = grammar.translate({ billType: BillType.WATER }, references);
    expect(result.filters).toEqual({ billType: BillType.WATER, hasBalance: true });
  });

  it('builds the worked example end to end', () => {
    const result = grammar.translate(
      { property: 'mabini', billType: BillType.WATER, balanceMin: 1000, hasBalance: true },
      references,
    );
    expect(result.filters).toEqual({
      propertyId: 'p-1',
      billType: BillType.WATER,
      balanceMin: 1000,
      hasBalance: true,
    });
    expect(result.chips.map((chip) => `${chip.label}: ${chip.value}`)).toEqual([
      'Property: Mabini Residences',
      'Owes for: Water',
      'Owes at least: ₱1,000',
    ]);
  });

  it('drops a field it cannot use rather than the whole parse', () => {
    const result = grammar.translate(
      { property: 'mabini', balanceMin: 'lots', billType: 'SPACE_RENT' },
      references,
    );
    expect(result.filters).toEqual({ propertyId: 'p-1' });
  });

  it('falls back to an unfiltered grid when the shape is unusable', () => {
    expect(grammar.translate('not an object', references).filters).toEqual({});
  });
});

describe('bills grammar', () => {
  const grammar = gridGrammar('bills');

  it('lets overdue win over a plain status, without two chips saying it', () => {
    const result = grammar.translate({ overdue: true, status: 'UNPAID' }, references);
    expect(result.filters).toEqual({ overdue: true });
    expect(result.chips).toEqual([{ key: 'overdue', label: 'Status', value: 'Overdue' }]);
  });

  it('drops a date window the server would ignore anyway', () => {
    // overdue rewrites dueDate, so a chip offering to remove a range that was
    // never applied would be a control with nothing behind it.
    const result = grammar.translate(
      { overdue: true, dueFrom: '2026-08-01', dueTo: '2026-08-31' },
      references,
    );
    expect(result.filters).toEqual({ overdue: true });
  });

  it('carries a date range as one removable chip', () => {
    const result = grammar.translate({ dueFrom: '2026-08-01', dueTo: '2026-08-31' }, references);
    expect(result.chips).toEqual([
      { key: 'dueFrom,dueTo', label: 'Due', value: '1 Aug 2026 to 31 Aug 2026' },
    ]);
  });
});

describe('leases grammar', () => {
  const grammar = gridGrammar('leases');

  it('lets a horizon stand alone', () => {
    // expiringInDays already excludes terminated and ended leases; pairing it
    // with `active` would let the user switch off half of one filter.
    const result = grammar.translate({ expiringInDays: 60, active: true }, references);
    expect(result.filters).toEqual({ expiringInDays: 60 });
    expect(result.chips).toEqual([
      { key: 'expiringInDays', label: 'Ending within', value: '2 months' },
    ]);
  });

  it('clamps a horizon past the grid maximum', () => {
    expect(grammar.translate({ expiringInDays: 900 }, references).filters).toEqual({});
  });
});
