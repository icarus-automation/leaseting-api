import { dateOnlyToday, daysBetweenUtc } from './date.util';

describe('date.util', () => {
  describe('dateOnlyToday', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('returns a date-only value at UTC midnight', () => {
      const today = dateOnlyToday();
      expect(today.getUTCHours()).toBe(0);
      expect(today.getUTCMinutes()).toBe(0);
    });

    it("is Manila's calendar date, not UTC's, in the small hours PH time", () => {
      // 2026-07-16 17:30 UTC = 2026-07-17 01:30 Manila. Read off the UTC clock
      // this returns the 16th, which is what made a report run "today" from a
      // Manila browser look like a report dated in the future.
      jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-07-16T17:30:00Z'));
      expect(dateOnlyToday().toISOString().slice(0, 10)).toBe('2026-07-17');
    });

    it('agrees with the UTC clock during PH office hours', () => {
      jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-07-16T06:00:00Z'));
      expect(dateOnlyToday().toISOString().slice(0, 10)).toBe('2026-07-16');
    });
  });

  describe('daysBetweenUtc', () => {
    it('counts whole days forward', () => {
      expect(daysBetweenUtc(new Date('2026-07-01'), new Date('2026-07-17'))).toBe(16);
    });

    it('goes negative when the second date is earlier', () => {
      expect(daysBetweenUtc(new Date('2026-07-17'), new Date('2026-07-01'))).toBe(-16);
    });
  });
});
