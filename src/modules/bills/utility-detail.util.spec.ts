import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  computeUtilityBreakdown,
  percentLabel,
  storedTaxBasis,
  toUtilityDetailJson,
  utilityBillFields,
  utilityChargeLines,
  type StoredUtilityDetail,
} from './utility-detail.util';

describe('computeUtilityBreakdown', () => {
  const detail = {
    periodFrom: '2026-02-25',
    periodTo: '2026-03-24',
    previousReading: 833,
    presentReading: 907,
    multiplier: 13.64,
    vatRate: 0.12,
    whtRate: 0.02,
  };

  it('reproduces the sample statement math', () => {
    const breakdown = computeUtilityBreakdown(detail as never);

    expect(breakdown.consumed.toNumber()).toBe(74);
    expect(breakdown.subtotal.toFixed(2)).toBe('1009.36');
    expect(breakdown.vat.toFixed(2)).toBe('121.12');
    expect(breakdown.wht.toFixed(2)).toBe('20.19');
    expect(breakdown.total.toFixed(2)).toBe('1110.29');
  });

  it('rejects readings that run backwards', () => {
    expect(() =>
      computeUtilityBreakdown({ ...detail, previousReading: 908 } as never),
    ).toThrow(BadRequestException);
  });

  it('handles zero consumption', () => {
    const breakdown = computeUtilityBreakdown({ ...detail, presentReading: 833 } as never);
    expect(breakdown.total.toNumber()).toBe(0);
  });

  it('adds the admin fee on the usage subtotal', () => {
    const breakdown = computeUtilityBreakdown({
      ...detail,
      vatRate: 0,
      whtRate: 0,
      adminFeeRate: 0.03,
    });

    expect(breakdown.subtotal.toFixed(2)).toBe('1009.36');
    expect(breakdown.adminFee.toFixed(2)).toBe('30.28');
    expect(breakdown.total.toFixed(2)).toBe('1039.64');
  });

  it('treats a missing admin fee as zero (legacy payloads)', () => {
    const breakdown = computeUtilityBreakdown(detail as never);
    expect(breakdown.adminFee.toNumber()).toBe(0);
    expect(breakdown.total.toFixed(2)).toBe('1110.29');
  });

  it('charges VAT and withholding on the usage plus the admin fee by default (whole charge)', () => {
    const breakdown = computeUtilityBreakdown({ ...detail, adminFeeRate: 0.03 });
    // 12% of (1009.36 + 30.28) = 124.7568; 2% of 1039.64 = 20.7928
    expect(breakdown.vat.toFixed(2)).toBe('124.76');
    expect(breakdown.wht.toFixed(2)).toBe('20.79');
    expect(breakdown.total.toFixed(2)).toBe('1143.61');
  });

  it('charges VAT and withholding on the admin fee alone when told to', () => {
    const breakdown = computeUtilityBreakdown({ ...detail, adminFeeRate: 0.03, taxBasis: 'ADMIN_FEE' });
    // 12% of 30.28 = 3.6336; 2% of 30.28 = 0.6056
    expect(breakdown.vat.toFixed(2)).toBe('3.63');
    expect(breakdown.wht.toFixed(2)).toBe('0.61');
    expect(breakdown.total.toFixed(2)).toBe('1042.66');
  });

  it('charges no VAT or withholding on the admin fee basis when there is no admin fee', () => {
    const breakdown = computeUtilityBreakdown({ ...detail, adminFeeRate: 0, taxBasis: 'ADMIN_FEE' });
    expect(breakdown.vat.isZero()).toBe(true);
    expect(breakdown.wht.isZero()).toBe(true);
    expect(breakdown.total.toFixed(2)).toBe('1009.36');
  });

  it('charges no VAT at 0%, whatever the basis', () => {
    const breakdown = computeUtilityBreakdown({ ...detail, adminFeeRate: 0.1, vatRate: 0, taxBasis: 'WHOLE_CHARGE' });
    expect(breakdown.vat.isZero()).toBe(true);
  });

  it('matches the docs example: 70 kWh at ₱13, 10% admin fee, 12% VAT, 2% withholding', () => {
    const docs = { ...detail, previousReading: 520, presentReading: 590, multiplier: 13, adminFeeRate: 0.1 };
    const whole = computeUtilityBreakdown(docs);
    expect([whole.subtotal, whole.adminFee, whole.vat, whole.wht, whole.total].map((value) => value.toFixed(2))).toEqual([
      '910.00',
      '91.00',
      '120.12',
      '20.02',
      '1101.10',
    ]);
    const feeOnly = computeUtilityBreakdown({ ...docs, taxBasis: 'ADMIN_FEE' });
    expect([feeOnly.vat, feeOnly.wht, feeOnly.total].map((value) => value.toFixed(2))).toEqual(['10.92', '1.82', '1010.10']);
  });
});

describe('toUtilityDetailJson', () => {
  const detail = {
    periodFrom: '2026-02-25',
    periodTo: '2026-03-24',
    previousReading: 833,
    presentReading: 907,
    multiplier: 13.64,
    adminFeeRate: 0.03,
    vatRate: 0,
    whtRate: 0,
  };

  it('stores all rates as strings and includes the admin fee', () => {
    const json = toUtilityDetailJson(detail, computeUtilityBreakdown(detail));
    expect(json.adminFeeRate).toBe('0.03');
    expect(json.vatRate).toBe('0');
    expect(json.whtRate).toBe('0');
    expect(json).not.toHaveProperty('totalBillAmount');
  });

  it('keeps the derived-rate audit figures when present', () => {
    const withTotals = { ...detail, totalBillAmount: 27493.93, totalConsumption: 189 };
    const json = toUtilityDetailJson(withTotals, computeUtilityBreakdown(withTotals));
    expect(json.totalBillAmount).toBe('27493.93');
    expect(json.totalConsumption).toBe('189.00');
  });
});

describe('utilityBillFields', () => {
  const detail = {
    periodFrom: '2026-02-25',
    periodTo: '2026-03-24',
    previousReading: 833,
    presentReading: 907,
    multiplier: 13.64,
    adminFeeRate: 0.03,
    vatRate: 0.12,
    whtRate: 0.02,
  };

  it('stores the worked-out amounts and the tax basis with the bill', () => {
    const { amount, utilityDetail } = utilityBillFields({ ...detail, taxBasis: 'ADMIN_FEE' });
    expect(amount.toFixed(2)).toBe('1042.66');
    expect(utilityDetail).toMatchObject({
      taxBasis: 'ADMIN_FEE',
      consumed: '74.00',
      subtotal: '1009.36',
      adminFee: '30.28',
      vat: '3.63',
      wht: '0.61',
    });
  });

  it('names the whole charge as the basis when none is given', () => {
    expect(utilityBillFields(detail).utilityDetail['taxBasis']).toBe('WHOLE_CHARGE');
  });

  it('adds up: subtotal + admin fee + VAT − withholding is the amount', () => {
    const { amount, utilityDetail } = utilityBillFields(detail);
    const stored = utilityDetail as unknown as StoredUtilityDetail;
    const sum = new Prisma.Decimal(stored.subtotal!)
      .plus(stored.adminFee!)
      .plus(stored.vat!)
      .minus(stored.wht!);
    expect(sum.toFixed(2)).toBe(amount.toFixed(2));
  });
});

describe('storedTaxBasis', () => {
  it('reads a known basis and ignores anything else', () => {
    expect(storedTaxBasis({ taxBasis: 'ADMIN_FEE' })).toBe('ADMIN_FEE');
    expect(storedTaxBasis({ taxBasis: 'SOMETHING' })).toBeUndefined();
    expect(storedTaxBasis({ vatRate: '0.12' })).toBeUndefined();
    expect(storedTaxBasis(null)).toBeUndefined();
  });
});

describe('utilityChargeLines', () => {
  const stored: StoredUtilityDetail = {
    periodFrom: '2026-02-25',
    periodTo: '2026-03-24',
    previousReading: '833.00',
    presentReading: '907.00',
    multiplier: '13.64',
    adminFeeRate: '0.03',
    vatRate: '0.12',
    taxBasis: 'WHOLE_CHARGE',
    whtRate: '0.02',
    subtotal: '1009.36',
    adminFee: '30.28',
    vat: '124.76',
    wht: '20.79',
  };

  it('lists subtotal, admin fee, VAT, withholding as a minus, then the total', () => {
    expect(utilityChargeLines(stored, new Prisma.Decimal('1143.61'))).toEqual([
      { label: 'Subtotal', amount: '1009.36' },
      { label: 'Admin fee', amount: '30.28' },
      { label: 'VAT (12%)', amount: '124.76' },
      { label: 'Withholding (2%)', amount: '-20.79' },
      { label: 'Total', amount: '1143.61' },
    ]);
  });

  it('leaves out lines that come to zero', () => {
    const plain = { ...stored, adminFeeRate: '0', adminFee: '0.00', vatRate: '0', vat: '0.00', whtRate: '0', wht: '0.00' };
    expect(utilityChargeLines(plain, new Prisma.Decimal('1009.36'))).toEqual([
      { label: 'Subtotal', amount: '1009.36' },
      { label: 'Total', amount: '1009.36' },
    ]);
  });

  it('has no lines for a bill stored before the amounts were', () => {
    const legacy = { ...stored, subtotal: undefined, adminFee: undefined, vat: undefined, wht: undefined };
    expect(utilityChargeLines(legacy, new Prisma.Decimal('1143.61'))).toEqual([]);
  });
});

describe('percentLabel', () => {
  it('shows a stored fraction as a short percent', () => {
    expect(percentLabel('0.12')).toBe('12%');
    expect(percentLabel('0.125')).toBe('12.5%');
    expect(percentLabel('0.0125')).toBe('1.25%');
    expect(percentLabel(undefined)).toBe('0%');
  });
});
