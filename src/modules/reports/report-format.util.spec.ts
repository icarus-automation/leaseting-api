import { BillType, PaymentMethod } from '@prisma/client';

import {
  billMemo,
  billTypeLabel,
  billingPeriodLabel,
  fullName,
  paymentMemo,
  paymentMethodLabel,
  paymentMethodWithDestination,
  toDateOnly,
  unitLabel,
} from './report-format.util';

const utc = (iso: string): Date => new Date(iso);

describe('report-format.util', () => {
  describe('toDateOnly', () => {
    it('keeps a @db.Date value on its own calendar day', () => {
      expect(toDateOnly(utc('2026-11-05T00:00:00Z'))).toBe('2026-11-05');
    });
  });

  describe('billingPeriodLabel', () => {
    it('names the month in UTC', () => {
      expect(billingPeriodLabel(utc('2026-11-01T00:00:00Z'))).toBe('November 2026');
    });

    it('does not slip into the previous month at the boundary', () => {
      expect(billingPeriodLabel(utc('2026-01-01T00:00:00Z'))).toBe('January 2026');
    });
  });

  describe('billMemo', () => {
    it('prefers the note a human wrote', () => {
      expect(billMemo(BillType.RENT, utc('2026-11-01'), '  Nov rent, paid early  ')).toBe(
        'Nov rent, paid early',
      );
    });

    it('falls back to the type and its billing period', () => {
      expect(billMemo(BillType.ELECTRICITY, utc('2026-11-01'), null)).toBe('Electricity · November 2026');
    });

    it('drops the period for manually entered bills that have none', () => {
      expect(billMemo(BillType.OTHER, null, '   ')).toBe('Other Charges');
    });
  });

  describe('paymentMemo', () => {
    it('describes what the payment settled when the payment has no note', () => {
      expect(paymentMemo(null, BillType.WATER, utc('2026-11-01'))).toBe('Payment for Water · November 2026');
    });

    it('prefers the payment note', () => {
      expect(paymentMemo('GCash ref sent by tenant', BillType.WATER, utc('2026-11-01'))).toBe(
        'GCash ref sent by tenant',
      );
    });
  });

  describe('labels', () => {
    it('reads a unit as unit then property', () => {
      expect(unitLabel('3B', 'Sunrise Tower')).toBe('Unit 3B · Sunrise Tower');
    });

    it('names a bill type', () => {
      expect(billTypeLabel(BillType.ASSOCIATION_DUES)).toBe('Association Dues');
    });

    it('names a payment method', () => {
      expect(paymentMethodLabel(PaymentMethod.ONLINE)).toBe('Online');
    });

    it('names the destination an online payment went to', () => {
      expect(paymentMethodWithDestination(PaymentMethod.ONLINE, 'BDO Savings')).toBe('Online · BDO Savings');
      expect(paymentMethodWithDestination(PaymentMethod.CHECK, null)).toBe('Check');
    });

    it('joins a tenant name', () => {
      expect(fullName({ firstName: 'Ana', lastName: 'Reyes' })).toBe('Ana Reyes');
    });
  });
});
