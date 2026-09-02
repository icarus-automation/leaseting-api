import { DEMO_RENT_PATTERNS } from '../../../../prisma/seeds/support';
import { readConsumptionSignals, readPaymentSignals } from './payment-behaviour.util';
import { bandPayment } from './risk-band.util';

/**
 * The production seed's delinquency demo, checked against the real bands.
 *
 * These three tenants exist so the feature can be shown on a fresh install:
 * one steady payer, one whose payment day is walking later every month, and
 * one in genuine arrears. That only works while each pattern lands in its own
 * band, and the patterns and the thresholds live in different files, so
 * nothing else would notice if a threshold moved and collapsed them into one.
 */
const today = new Date('2026-08-24T00:00:00.000Z');

/** Rent per room, matching UNIT_RENTS in prisma/seeds/prod-data.ts. */
const RENT = { juan: 4800, maria: 4500, mark: 4200 };

/**
 * A tenant's rent history: settled months first, then the open ones, ending
 * with the current month.
 *
 * The open months sit at the end because that is where the seed leaves them,
 * and it matters: an open bill counts as late by however long it has been
 * open, so where it falls in the series is what decides the trend.
 */
function rents(lateBy: readonly number[], dueDay: number, unpaidMonths = 0) {
  const total = lateBy.length + unpaidMonths;

  const settledEvents = lateBy.map((late, index) => {
    const dueDate = dueOn(dueDay, total - 1 - index);
    const settledOn = new Date(dueDate);
    settledOn.setUTCDate(settledOn.getUTCDate() + late);
    return { dueDate, settledOn };
  });

  const openEvents = Array.from({ length: unpaidMonths }, (_, index) => ({
    dueDate: dueOn(dueDay, unpaidMonths - 1 - index),
    settledOn: null,
  }));

  return [...settledEvents, ...openEvents];
}

function dueOn(dueDay: number, monthsBack: number): Date {
  return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - monthsBack, dueDay));
}

function bandOf(
  events: ReturnType<typeof rents>,
  monthlyRent: number,
  balance: number,
  maxDaysOverdue: number,
) {
  return bandPayment(
    {
      signals: readPaymentSignals(events, today),
      maxDaysOverdue,
      outstandingBalance: balance,
      monthlyRent,
    },
    readConsumptionSignals([]),
  );
}

/** 101: five months, every one settled before it fell due. */
const juan = () => bandOf(rents(DEMO_RENT_PATTERNS.stable, 5), RENT.juan, 0, 0);

/**
 * 105: five settled months plus the current one part-paid, so the open bill is
 * nineteen days old on the date above. Its balance stays well under two months
 * of rent and it is nowhere near thirty days past due, so neither high-risk
 * rule can fire, which is the whole point of this tenant.
 */
const mark = () => bandOf(rents(DEMO_RENT_PATTERNS.drift, 5, 1), RENT.mark, 2_200, 19);

/** 102: four settled months, then last month and this month missed outright. */
const maria = () => bandOf(rents(DEMO_RENT_PATTERNS.highRisk, 5, 2), RENT.maria, 10_247, 50);

describe('seeded delinquency demo', () => {
  it('reads 101 Juan as stable', () => {
    const result = juan();
    expect(result.band).toBe('STABLE');
    expect(result.reason).toBe('Pays on or before the due date.');
  });

  it('reads 105 Mark as payment drift, on the slope rather than on arrears', () => {
    const result = mark();
    expect(result.band).toBe('PAYMENT_DRIFT');
    expect(result.reason).toContain('later each month');
  });

  it('reads 102 Maria as high default risk', () => {
    expect(maria().band).toBe('HIGH_DEFAULT_RISK');
  });

  it('gives the three tenants three different badges', () => {
    expect(new Set([juan().band, mark().band, maria().band]).size).toBe(3);
  });
});
