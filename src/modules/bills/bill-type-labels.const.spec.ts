import { BillType } from '@prisma/client';

import { MANUAL_BILL_TYPE_MESSAGE, billLabel, manualBillTypeMessage } from './bill-type-labels.const';

describe('manualBillTypeMessage', () => {
  it('explains a parking pass bill comes from its pass', () => {
    expect(manualBillTypeMessage({ property: 'type', value: BillType.PARKING_PASS })).toBe(MANUAL_BILL_TYPE_MESSAGE);
  });

  it('lists the hand-raised types for anything else', () => {
    const message = manualBillTypeMessage({ property: 'type', value: 'RENTT' });
    expect(message).toContain('type must be one of the following values: RENT');
    expect(message).not.toContain('PARKING_PASS');
  });
});

describe('billLabel', () => {
  it('uses the snapshotted charge name when present', () => {
    expect(billLabel({ type: BillType.OTHER, chargeName: 'Late fee' })).toBe('Late fee');
  });

  it('falls back to the bill-type label', () => {
    expect(billLabel({ type: BillType.RENT, chargeName: null })).toBe('Rent');
  });
});
