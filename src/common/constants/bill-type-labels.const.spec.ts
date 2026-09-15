import { BillType } from '@prisma/client';

import { billLabel } from './bill-type-labels.const';

describe('billLabel', () => {
  it('uses the snapshotted charge name when present', () => {
    expect(billLabel({ type: BillType.OTHER, chargeName: 'Late fee' })).toBe('Late fee');
  });

  it('falls back to the bill-type label', () => {
    expect(billLabel({ type: BillType.RENT, chargeName: null })).toBe('Rent');
  });
});
