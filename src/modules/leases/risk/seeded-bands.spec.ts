import { DEMO_RENT_PATTERNS } from '../../../../prisma/seeds/support';
import { readConsumptionSignals, readPaymentSignals } from './payment-behaviour.util';
import { bandPayment } from './risk-band.util';

/**
 * The production seed's delinquency demo, checked against the real bands.
 *
 * These three tenants exist so the feature can be shown on a fresh install:
 * one steady payer, one whose payment day is walking later every month, and
 * one in genuine arrears. That only works while each pattern lands in its own
 * band — and the patterns and the thresholds live in different files, so
 * nothing else would notice if a threshold moved and collapsed them into one.
 */
const RENT = 4500;
const today = new Date('2026-08-24T00:00:00.000Z');

/** Rent due on `dueDay` each month, settled `lateBy` days later. */
function rents(lateBy: readonly number[], dueDay: number, unpaidMonths = 0) {
  const total = lateBy.length + unpaidMonths;
  const settledEvents = lateBy.map((late, index) => {
    const dueDate = dueOn(dueDay, total - index);
    const settledOn = new Date(dueDate);
    settledOn.setUTCDate(settledOn.getUTCDate() + late);
    return { dueDate, settledOn };
  });

  const openEvents = Array.from({ length: unpaidMonths }, (_, index) => ({
    dueDate: dueOn(dueDay, unpaidMonths - index),
    settledOn: null,
  }));

  return [...settledEvents, ...openEvents];
}

function dueOn(dueDay: number, monthsBack: number): Date {
  return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - monthsBack, dueDay));
}

function bandOf(events: ReturnType<typeof rents>, balance: number, maxDaysOverdue: number) {
  return bandPayment(
    {
      signals: readPaymentSignals(events, today),
      maxDaysOverdue,
      outstandingBalance: balance,
      monthlyRent: RENT,
    },
    readConsumptionSignals([]),
  );
}

describe('seeded delinquency demo', () => {
  it('reads 101 Juan as stable', () => {
    const result = bandOf(rents(DEMO_RENT_PATTERNS.stable, 5), 0, 0);
    expect(result.band).toBe('STABLE');
    expect(result.reason).toBe('Pays on or before the due date.');
  });

  it('reads 105 Mark as payment drift, on the slope rather than on arrears', () => {
    // The part payment leaves a balance well under two months' rent and the
    // bill is only days past due, so neither high-risk rule can fire — which
    // is the whole point of this tenant.
    const result = bandOf(rents(DEMO_RENT_PATTERNS.drift, 15), 2_500, 9);
    expect(result.band).toBe('PAYMENT_DRIFT');
    expect(result.reason).toContain('later each month');
  });

  it('reads 102 Maria as high default risk', () => {
    const result = bandOf(rents(DEMO_RENT_PATTERNS.highRisk, 5, 2), 9_525, 50);
    expect(result.band).toBe('HIGH_DEFAULT_RISK');
  });

  it('gives the three tenants three different badges', () => {
    const bands = [
      bandOf(rents(DEMO_RENT_PATTERNS.stable, 5), 0, 0).band,
      bandOf(rents(DEMO_RENT_PATTERNS.drift, 15), 2_500, 9).band,
      bandOf(rents(DEMO_RENT_PATTERNS.highRisk, 5, 2), 9_525, 50).band,
    ];
    expect(new Set(bands).size).toBe(3);
  });
});
