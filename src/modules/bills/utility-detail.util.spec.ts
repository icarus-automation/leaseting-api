import { BadRequestException } from '@nestjs/common';

import { computeUtilityBreakdown, toUtilityDetailJson } from './utility-detail.util';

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

  // Mirrors the client's sample SOA "CARGO LIFT" section: 74 kWh × 13.64 =
  // 1,009.36 + 12% VAT (121.12) − 2% WHT (20.19) = 1,110.29.
  it('reproduces the sample statement math', () => {
    const breakdown = computeUtilityBreakdown(detail as never);

    expect(breakdown.consumed.toNumber()).toBe(74);
    expect(breakdown.total.toFixed(2)).toBe('1009.36');
    expect(breakdown.vat.toFixed(2)).toBe('121.12');
    expect(breakdown.wht.toFixed(2)).toBe('20.19');
    expect(breakdown.netDue.toFixed(2)).toBe('1110.29');
  });

  it('rejects readings that run backwards', () => {
    expect(() =>
      computeUtilityBreakdown({ ...detail, previousReading: 908 } as never),
    ).toThrow(BadRequestException);
  });

  it('handles zero consumption', () => {
    const breakdown = computeUtilityBreakdown({ ...detail, presentReading: 833 } as never);
    expect(breakdown.netDue.toNumber()).toBe(0);
  });

  // Receipt formula: (bill ÷ consumption) × consumed + admin fee, no VAT/WHT.
  it('adds the admin fee on the consumption subtotal', () => {
    const breakdown = computeUtilityBreakdown({
      ...detail,
      vatRate: 0,
      whtRate: 0,
      adminFeeRate: 0.03,
    });

    expect(breakdown.total.toFixed(2)).toBe('1009.36');
    expect(breakdown.adminFee.toFixed(2)).toBe('30.28');
    expect(breakdown.netDue.toFixed(2)).toBe('1039.64');
  });

  it('treats a missing admin fee as zero (legacy payloads)', () => {
    const breakdown = computeUtilityBreakdown(detail as never);
    expect(breakdown.adminFee.toNumber()).toBe(0);
    expect(breakdown.netDue.toFixed(2)).toBe('1110.29');
  });

  it('stacks admin fee with VAT and WHT on the same subtotal', () => {
    const breakdown = computeUtilityBreakdown({ ...detail, adminFeeRate: 0.03 });
    // 1,009.36 + 30.28 + 121.12 − 20.19
    expect(breakdown.netDue.toFixed(2)).toBe('1140.57');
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
    const json = toUtilityDetailJson(detail);
    expect(json.adminFeeRate).toBe('0.03');
    expect(json.vatRate).toBe('0');
    expect(json.whtRate).toBe('0');
    expect(json).not.toHaveProperty('totalBillAmount');
  });

  it('keeps the derived-rate audit figures when present', () => {
    const json = toUtilityDetailJson({
      ...detail,
      totalBillAmount: 27493.93,
      totalConsumption: 189,
    });
    expect(json.totalBillAmount).toBe('27493.93');
    expect(json.totalConsumption).toBe('189.00');
  });
});
