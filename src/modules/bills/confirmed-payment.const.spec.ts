import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CONFIRMED_PAYMENT_SQL, CONFIRMED_PAYMENT_WHERE } from './confirmed-payment.const';

describe('confirmed payment aggregates', () => {
  it('treats only non-voided rows as confirmed money', () => {
    expect(CONFIRMED_PAYMENT_WHERE).toEqual({ voidedAt: null });
    expect(CONFIRMED_PAYMENT_SQL.sql).toBe('p.voided_at IS NULL');
  });

  it.each([
    'reports/reports.service.ts',
    'reports/receivables.query.ts',
    'reports/delinquency.query.ts',
    'reports/revenue-by-resident.query.ts',
    'leases/risk/lease-risk.service.ts',
    'soa/soa.service.ts',
    'kit/rules/kit-rules.service.ts',
    'kit/data/payments.dataset.ts',
    'bills/bill-settlement.ts',
  ])('excludes voided payments in %s', (relative) => {
    const source = readFileSync(join(__dirname, '../../modules', relative), 'utf8');
    expect(
      source.includes('CONFIRMED_PAYMENT_WHERE') ||
        source.includes('CONFIRMED_PAYMENT_AMOUNT_SELECT') ||
        source.includes('${CONFIRMED_PAYMENT_SQL}') ||
        source.includes('voidedAt: null'),
    ).toBe(true);
  });
});
