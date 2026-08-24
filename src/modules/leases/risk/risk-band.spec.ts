import {
  readConsumptionSignals,
  readPaymentSignals,
  type ConsumptionEvent,
  type RentEvent,
} from './payment-behaviour.util';
import { bandPayment, bandRetention } from './risk-band.util';

const today = new Date('2026-08-24T00:00:00.000Z');

function day(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

/** Rent due on the 5th of each month, settled `lateBy` days after. */
function rent(months: string[], lateBy: number[]): RentEvent[] {
  return months.map((month, index) => {
    const dueDate = day(`${month}-05`);
    const settled = new Date(dueDate);
    settled.setUTCDate(settled.getUTCDate() + lateBy[index]);
    return { dueDate, settledOn: settled };
  });
}

describe('readPaymentSignals', () => {
  it('reads the drift the feature exists to catch', () => {
    // The 5th, then the 12th, then the 22nd — the pattern that is invisible to
    // an arrears report because every one of these bills was paid.
    const signals = readPaymentSignals(
      rent(['2026-05', '2026-06', '2026-07'], [0, 7, 17]),
      today,
    );
    expect(signals.latenessDays).toEqual([0, 7, 17]);
    expect(signals.driftDaysPerPeriod).toBe(8.5);
    expect(signals.latestLatenessDays).toBe(17);
  });

  it('reads an early payer as negative lateness, not zero', () => {
    const signals = readPaymentSignals(rent(['2026-06', '2026-07'], [-3, -2]), today);
    expect(signals.latenessDays).toEqual([-3, -2]);
    expect(signals.averageLatenessDays).toBe(-2.5);
  });

  it('counts an unpaid bill as late by however long it has been open', () => {
    // Otherwise a tenant who simply stopped paying drops out of the series and
    // registers as improving.
    const signals = readPaymentSignals(
      [{ dueDate: day('2026-07-05'), settledOn: null }],
      today,
    );
    expect(signals.latenessDays).toEqual([50]);
  });

  it('leaves out a bill that is not due yet', () => {
    // Rent is raised about a week ahead of its due date, so one of these is
    // almost always on the ledger. Scoring it as "12 days early" would flatten
    // the trend of a tenant who is genuinely slipping.
    const signals = readPaymentSignals(
      [
        ...rent(['2026-05', '2026-06', '2026-07'], [0, 7, 17]),
        { dueDate: day('2026-09-05'), settledOn: null },
      ],
      today,
    );
    expect(signals.latenessDays).toEqual([0, 7, 17]);
    expect(signals.latestLatenessDays).toBe(17);
  });

  it('still counts a bill that is past due and open', () => {
    const signals = readPaymentSignals(
      [
        ...rent(['2026-05', '2026-06'], [0, 7]),
        { dueDate: day('2026-08-05'), settledOn: null },
      ],
      today,
    );
    expect(signals.latenessDays).toEqual([0, 7, 19]);
  });

  it('withholds a trend below three charges', () => {
    const signals = readPaymentSignals(rent(['2026-06', '2026-07'], [0, 20]), today);
    expect(signals.driftDaysPerPeriod).toBeNull();
  });

  it('orders by due date regardless of the order it was handed', () => {
    const scrambled = rent(['2026-07', '2026-05', '2026-06'], [17, 0, 7]);
    expect(readPaymentSignals(scrambled, today).latenessDays).toEqual([0, 7, 17]);
  });

  it('reports nothing rather than zero when there is no history', () => {
    const signals = readPaymentSignals([], today);
    expect(signals.averageLatenessDays).toBeNull();
    expect(signals.sampleSize).toBe(0);
  });
});

describe('readConsumptionSignals', () => {
  function periods(values: number[]): ConsumptionEvent[] {
    return values.map((consumption, index) => ({
      periodStart: day(`2026-0${index + 1}-01`),
      consumption,
    }));
  }

  it('reads a collapse against the earlier baseline', () => {
    const signals = readConsumptionSignals(periods([200, 210, 190, 180, 5, 0]));
    expect(signals.dropRatio).toBeGreaterThan(0.9);
    expect(signals.quietPeriods).toBe(2);
  });

  it('does not treat a single quiet month as a collapse', () => {
    const signals = readConsumptionSignals(periods([200, 210, 190, 180, 195, 10]));
    expect(signals.quietPeriods).toBe(1);
  });

  it('never reports a negative drop when usage rose', () => {
    const signals = readConsumptionSignals(periods([100, 100, 100, 300, 320]));
    expect(signals.dropRatio).toBe(0);
  });

  it('withholds a ratio when there is no baseline to fall from', () => {
    expect(readConsumptionSignals(periods([120, 130])).dropRatio).toBeNull();
  });
});

describe('bandPayment', () => {
  const quiet = readConsumptionSignals([]);

  function band(events: RentEvent[], overrides: Partial<Parameters<typeof bandPayment>[0]> = {}) {
    return bandPayment(
      {
        signals: readPaymentSignals(events, today),
        maxDaysOverdue: 0,
        outstandingBalance: 0,
        monthlyRent: 10_000,
        ...overrides,
      },
      quiet,
    );
  }

  it('calls a steady payer stable', () => {
    expect(band(rent(['2026-05', '2026-06', '2026-07'], [0, 1, 0])).band).toBe('STABLE');
  });

  it('calls a slipping payer drift, and says by how much', () => {
    const result = band(rent(['2026-05', '2026-06', '2026-07'], [0, 7, 17]));
    expect(result.band).toBe('PAYMENT_DRIFT');
    expect(result.reason).toContain('9 days later each month');
  });

  it('does not call small, flat lateness a drift', () => {
    // Consistently two days late is a habit, not a slide.
    expect(band(rent(['2026-05', '2026-06', '2026-07'], [2, 2, 2])).band).toBe('STABLE');
  });

  it('escalates on days overdue regardless of the trend', () => {
    const result = band(rent(['2026-06', '2026-07'], [0, 0]), { maxDaysOverdue: 34 });
    expect(result.band).toBe('HIGH_DEFAULT_RISK');
    expect(result.reason).toBe('Rent 34 days past due.');
  });

  it('escalates on a balance worth months of rent', () => {
    const result = band(rent(['2026-05', '2026-06', '2026-07'], [0, 0, 0]), {
      outstandingBalance: 25_000,
      monthlyRent: 10_000,
    });
    expect(result.band).toBe('HIGH_DEFAULT_RISK');
    expect(result.reason).toBe('Owes 2 months of rent.');
  });

  it('says so plainly when there is not enough history', () => {
    expect(band([]).band).toBe('INSUFFICIENT_DATA');
    expect(band(rent(['2026-07'], [0])).band).toBe('INSUFFICIENT_DATA');
  });

  it('raises abandonment only when a quiet unit also owes money', () => {
    const collapsed = readConsumptionSignals(
      [200, 210, 190, 180, 2, 0].map((consumption, index) => ({
        periodStart: day(`2026-0${index + 1}-01`),
        consumption,
      })),
    );
    const signals = readPaymentSignals(rent(['2026-05', '2026-06', '2026-07'], [0, 0, 0]), today);

    expect(
      bandPayment(
        { signals, maxDaysOverdue: 0, outstandingBalance: 5_000, monthlyRent: 10_000 },
        collapsed,
      ).abandonmentWatch,
    ).toBe(true);

    // Same empty-looking unit, nothing owed: they went on holiday.
    expect(
      bandPayment(
        { signals, maxDaysOverdue: 0, outstandingBalance: 0, monthlyRent: 10_000 },
        collapsed,
      ).abandonmentWatch,
    ).toBe(false);
  });
});

describe('bandRetention', () => {
  const base = {
    daysToLeaseEnd: 45,
    paymentBand: 'STABLE' as const,
    priorLeaseCount: 0,
    tenureMonths: 14,
    abandonmentWatch: false,
  };

  it('says nothing at all outside the renewal window', () => {
    // A "likely to leave" badge eight months out is a label a manager acts on
    // far too early, from signals that do not exist yet.
    expect(bandRetention({ ...base, daysToLeaseEnd: 200 })).toBeNull();
    expect(bandRetention({ ...base, daysToLeaseEnd: -5 })).toBeNull();
  });

  it('reads a repeat renewer who pays on time as likely to stay', () => {
    const result = bandRetention({ ...base, priorLeaseCount: 2 });
    expect(result?.band).toBe('LIKELY_RENEW');
    expect(result?.reason).toContain('Renewed 2 times');
  });

  it('reads arrears at renewal time as likely to leave', () => {
    expect(bandRetention({ ...base, paymentBand: 'HIGH_DEFAULT_RISK' })?.band).toBe('LIKELY_LEAVE');
  });

  it('lets an empty-looking unit override a clean payment record', () => {
    const result = bandRetention({ ...base, priorLeaseCount: 3, abandonmentWatch: true });
    expect(result?.band).toBe('LIKELY_LEAVE');
  });

  it('admits uncertainty on a first term rather than inventing a call', () => {
    expect(bandRetention({ ...base, tenureMonths: 4 })?.reason).toContain('Not enough history');
  });
});
