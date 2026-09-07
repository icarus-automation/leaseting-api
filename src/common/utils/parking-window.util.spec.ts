import {
  isInParkingWindow,
  minuteOfDayInManila,
  splitStayByWindow,
} from './parking-window.util';

/** Naive Manila local → Date. PHT is UTC+8 year-round. */
const pht = (local: string) => new Date(`${local}+08:00`);

describe('parking window', () => {
  it('reads Manila minute-of-day from a UTC instant', () => {
    expect(minuteOfDayInManila(pht('2026-09-06T18:00:00'))).toBe(18 * 60);
    expect(minuteOfDayInManila(pht('2026-09-07T06:00:00'))).toBe(6 * 60);
  });

  it('treats overnight 18:00–06:00 as spanning midnight, end exclusive', () => {
    const start = 18 * 60;
    const end = 6 * 60;
    expect(isInParkingWindow(18 * 60, start, end)).toBe(true);
    expect(isInParkingWindow(23 * 60 + 59, start, end)).toBe(true);
    expect(isInParkingWindow(0, start, end)).toBe(true);
    expect(isInParkingWindow(5 * 60 + 59, start, end)).toBe(true);
    expect(isInParkingWindow(6 * 60, start, end)).toBe(false);
    expect(isInParkingWindow(12 * 60, start, end)).toBe(false);
    expect(isInParkingWindow(17 * 60 + 59, start, end)).toBe(false);
  });

  it('splits a stay that starts before the window and ends after dawn', () => {
    const split = splitStayByWindow(
      pht('2026-09-06T17:00:00'),
      pht('2026-09-07T08:00:00'),
      18 * 60,
      6 * 60,
    );
    // 17:00–18:00 out (60), 18:00–06:00 in (12h), 06:00–08:00 out (120)
    expect(split.inWindowMinutes).toBe(12 * 60);
    expect(split.outWindowMinutes).toBe(60 + 120);
  });
});
