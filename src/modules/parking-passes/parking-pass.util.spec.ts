import {
  addCalendarMonth,
  firstPassPeriod,
  passCovers,
  plateCheckReason,
  plateDisplay,
  plateMatchKey,
  renewedPassPeriod,
  utcDay,
} from './parking-pass.util';

const day = (iso: string) => utcDay(new Date(`${iso}T00:00:00.000Z`));
const iso = (date: Date) => date.toISOString().slice(0, 10);

describe('plate match key', () => {
  it('folds spaces and dashes into one uppercase key and keeps them on the display', () => {
    expect(plateMatchKey('ABc-123')).toBe('ABC123');
    expect(plateMatchKey('ABC 123')).toBe('ABC123');
    expect(plateDisplay('ABc-123')).toBe('ABC-123');
    expect(plateDisplay('ABC 123')).toBe('ABC 123');
  });
});

describe('one calendar month', () => {
  it('clamps 31 Jan to 28 Feb and covers that end date', () => {
    const period = firstPassPeriod(day('2026-01-31'));
    expect(iso(period.periodStart)).toBe('2026-01-31');
    expect(iso(period.periodEnd)).toBe('2026-02-28');
    expect(passCovers(period.periodEnd, 0, day('2026-02-28'))).toBe(true);
    expect(passCovers(period.periodEnd, 0, day('2026-03-01'))).toBe(false);
  });

  it('keeps 29 Feb when the next month is a leap February', () => {
    expect(iso(addCalendarMonth(day('2024-01-31')))).toBe('2024-02-29');
  });

  it('keeps the same day when the next month has it', () => {
    expect(iso(addCalendarMonth(day('2026-01-15')))).toBe('2026-02-15');
  });
});

describe('renewal', () => {
  const paidUntil = day('2026-02-28');

  it('extends from the current paid-through day while the pass still covers the payment day', () => {
    const period = renewedPassPeriod(paidUntil, day('2026-02-10'), 0);
    expect(iso(period.periodStart)).toBe('2026-03-01');
    expect(iso(period.periodEnd)).toBe('2026-03-28');
  });

  it('starts the new period on the payment day after the pass has lapsed', () => {
    const period = renewedPassPeriod(paidUntil, day('2026-03-10'), 0);
    expect(iso(period.periodStart)).toBe('2026-03-10');
    expect(iso(period.periodEnd)).toBe('2026-04-10');
  });

  it('still extends from the paid-through day during grace, and grace does not move that day', () => {
    const period = renewedPassPeriod(paidUntil, day('2026-03-02'), 3);
    expect(iso(period.periodStart)).toBe('2026-03-01');
    expect(iso(period.periodEnd)).toBe('2026-03-28');
    expect(passCovers(paidUntil, 3, day('2026-03-03'))).toBe(true);
    expect(passCovers(paidUntil, 3, day('2026-03-04'))).toBe(false);
    expect(passCovers(paidUntil, 0, day('2026-03-02'))).toBe(false);
  });
});

describe('plate check reason', () => {
  it('reports none, valid, and lapsed without a stored status', () => {
    const paidUntil = day('2026-02-28');
    expect(plateCheckReason(null, 0, day('2026-02-28'))).toBe('none');
    expect(plateCheckReason({ paidUntil }, 0, day('2026-02-28'))).toBe('valid');
    expect(plateCheckReason({ paidUntil }, 0, day('2026-03-01'))).toBe('lapsed');
    expect(plateCheckReason({ paidUntil }, 1, day('2026-03-01'))).toBe('valid');
  });
});
