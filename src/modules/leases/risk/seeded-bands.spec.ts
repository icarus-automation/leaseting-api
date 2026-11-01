import { DEMO_RENT_DUE_OFFSET_DAYS, DEMO_RENT_PATTERNS } from '../../../../prisma/seeds/support';
import { readConsumptionSignals, readPaymentSignals } from './payment-behaviour.util';
import { bandPayment } from './risk-band.util';

const today = new Date('2026-08-24T00:00:00.000Z');

const RENT = { ace: 4500, maria: 4500, mark: 4200 };
const OPEN_RENT_DAYS_OVERDUE = {
  maria: -DEMO_RENT_DUE_OFFSET_DAYS.mariaOverdue,
  mark: -DEMO_RENT_DUE_OFFSET_DAYS.markPartPaid,
} as const;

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

const ace = () => bandOf(rents([0, 0, 0], 24, 1), RENT.ace, 6_500, 0);

const mark = () =>
  bandOf(
    rents(DEMO_RENT_PATTERNS.drift, 10, 1),
    RENT.mark,
    2_200,
    OPEN_RENT_DAYS_OVERDUE.mark,
  );

const maria = () =>
  bandOf(
    rents(DEMO_RENT_PATTERNS.late, 16, 1),
    RENT.maria,
    4_500,
    OPEN_RENT_DAYS_OVERDUE.maria,
  );

describe('seeded delinquency demo', () => {
  it('reads 106 Ace as stable', () => {
    const result = ace();
    expect(result.band).toBe('STABLE');
    expect(result.reason).toBe('Pays on or before the due date.');
  });

  it('reads 105 Mark as payment drift, on the slope rather than on arrears', () => {
    const result = mark();
    expect(result.band).toBe('PAYMENT_DRIFT');
    expect(result.reason).toContain('later each month');
  });

  it('keeps Maria out of a month-plus default-risk state', () => {
    expect(maria().band).toBe('STABLE');
  });

  it('keeps every open-rent example within two weeks of its due date', () => {
    expect(Math.max(...Object.values(OPEN_RENT_DAYS_OVERDUE))).toBeLessThanOrEqual(14);
  });
});
