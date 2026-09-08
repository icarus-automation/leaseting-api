import { dateOnlyToday, daysBetweenUtc, manilaDayStart } from './date.util';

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

  describe('manilaDayStart', () => {
    it('is 16:00 UTC the previous day, which is Manila midnight', () => {
      const start = manilaDayStart(new Date('2026-09-07T03:00:00Z'));
      expect(start.toISOString()).toBe('2026-09-06T16:00:00.000Z');
    });

    it('keeps the whole Manila day, including the graveyard shift', () => {
      // 00:30 Manila on the 7th. A day boundary read off UTC would put this
      // shift on the 6th and drop its cash out of "today".
      const start = manilaDayStart(new Date('2026-09-06T16:30:00Z'));
      expect(start.toISOString()).toBe('2026-09-06T16:00:00.000Z');
    });

    it('rolls over at Manila midnight, not UTC midnight', () => {
      const before = manilaDayStart(new Date('2026-09-06T15:59:00Z'));
      const after = manilaDayStart(new Date('2026-09-06T16:01:00Z'));
      expect(before.toISOString()).toBe('2026-09-05T16:00:00.000Z');
      expect(after.toISOString()).toBe('2026-09-06T16:00:00.000Z');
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
