import { DEMO_RENT_PATTERNS } from '../../../../prisma/seeds/support';
import { readConsumptionSignals, readPaymentSignals } from './payment-behaviour.util';
import { bandPayment } from './risk-band.util';

const today = new Date('2026-08-24T00:00:00.000Z');

const RENT = { juan: 4800, maria: 4500, mark: 4200 };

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

const juan = () => bandOf(rents(DEMO_RENT_PATTERNS.stable, 5), RENT.juan, 0, 0);

const mark = () => bandOf(rents(DEMO_RENT_PATTERNS.drift, 5, 1), RENT.mark, 2_200, 19);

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
