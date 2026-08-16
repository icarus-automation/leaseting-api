import {
  addDaysUtc,
  candidatePeriods,
  diffDaysUtc,
  manilaToday,
  monthKey,
  periodStart,
  rentDueDate,
} from './billing-period.util';

const utc = (iso: string): Date => new Date(iso);

describe('billing-period.util', () => {
  describe('manilaToday', () => {
    it('returns a date-only value at UTC midnight', () => {
      const today = manilaToday();
      expect(today.getUTCHours()).toBe(0);
      expect(today.getUTCMinutes()).toBe(0);
    });

    it('is Manila\'s calendar date, not UTC\'s, around midnight PH', () => {
      // 2026-07-16 17:30 UTC = 2026-07-17 01:30 Manila.
      jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-07-16T17:30:00Z'));
      expect(manilaToday().toISOString().slice(0, 10)).toBe('2026-07-17');
      jest.restoreAllMocks();
    });
  });

  describe('periodStart', () => {
    it('truncates to the first of the month', () => {
      expect(periodStart(utc('2026-07-17')).toISOString().slice(0, 10)).toBe('2026-07-01');
    });
  });

  describe('candidatePeriods', () => {
    it('spans previous, current, and next month', () => {
      const [prev, current, next] = candidatePeriods(utc('2026-07-17'));
      expect(prev.toISOString().slice(0, 10)).toBe('2026-06-01');
      expect(current.toISOString().slice(0, 10)).toBe('2026-07-01');
      expect(next.toISOString().slice(0, 10)).toBe('2026-08-01');
    });

    it('rolls across year boundaries', () => {
      const [prev, , next] = candidatePeriods(utc('2026-01-15'));
      expect(prev.toISOString().slice(0, 10)).toBe('2025-12-01');
      expect(next.toISOString().slice(0, 10)).toBe('2026-02-01');
    });
  });

  describe('rentDueDate', () => {
    it('uses the due day as-is when the month has it', () => {
      expect(rentDueDate(utc('2026-07-01'), 15).toISOString().slice(0, 10)).toBe('2026-07-15');
    });

    it('clamps day 31 to a 30-day month', () => {
      expect(rentDueDate(utc('2026-06-01'), 31).toISOString().slice(0, 10)).toBe('2026-06-30');
    });

    it('clamps to February correctly, leap and non-leap', () => {
      expect(rentDueDate(utc('2026-02-01'), 31).toISOString().slice(0, 10)).toBe('2026-02-28');
      expect(rentDueDate(utc('2028-02-01'), 30).toISOString().slice(0, 10)).toBe('2028-02-29');
    });
  });

  describe('addDaysUtc / diffDaysUtc', () => {
    it('round-trip', () => {
      const start = utc('2026-07-28');
      const later = addDaysUtc(start, 7);
      expect(later.toISOString().slice(0, 10)).toBe('2026-08-04');
      expect(diffDaysUtc(start, later)).toBe(7);
      expect(diffDaysUtc(later, start)).toBe(-7);
    });
  });

  describe('monthKey', () => {
    it('is stable within a month and distinct across months', () => {
      expect(monthKey('lease-1', utc('2026-07-01'))).toBe(monthKey('lease-1', utc('2026-07-31')));
      expect(monthKey('lease-1', utc('2026-07-01'))).not.toBe(monthKey('lease-1', utc('2026-08-01')));
      expect(monthKey('lease-1', utc('2026-07-01'))).not.toBe(monthKey('lease-2', utc('2026-07-01')));
    });
  });
});
