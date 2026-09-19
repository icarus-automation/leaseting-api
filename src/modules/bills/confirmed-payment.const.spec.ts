import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CONFIRMED_PAYMENT_WHERE } from './confirmed-payment.const';

describe('confirmed payment aggregates', () => {
  it('treats only non-voided rows as confirmed money', () => {
    expect(CONFIRMED_PAYMENT_WHERE).toEqual({ voidedAt: null });
  });

  it.each([
    'reports/reports.service.ts',
    'reports/receivables.query.ts',
    'reports/delinquency.service.ts',
    'leases/risk/lease-risk.service.ts',
    'soa/soa.service.ts',
    'kit/rules/kit-rules.service.ts',
    'kit/data/payments.dataset.ts',
    'bills/payments.service.ts',
  ])('excludes voided payments in %s', (relative) => {
    const source = readFileSync(join(__dirname, '../../modules', relative), 'utf8');
    expect(
      source.includes('CONFIRMED_PAYMENT_WHERE') ||
        source.includes('CONFIRMED_PAYMENT_AMOUNT_SELECT') ||
        source.includes('voidedAt: null'),
    ).toBe(true);
  });
});
