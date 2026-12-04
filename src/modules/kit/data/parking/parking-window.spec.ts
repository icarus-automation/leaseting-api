import { manilaDayStart } from '../../../../common/utils/date.util';
import { resolveParkingWindow } from './parking-window';

/** Friday, Dec 4, 2026, 11:00 AM in Manila. */
const NOW = new Date('2026-12-04T03:00:00.000Z');
const manilaMidnight = (iso: string) => new Date(Date.parse(`${iso}T00:00:00.000Z`) - 8 * 60 * 60 * 1000);

describe('resolveParkingWindow', () => {
  it("reads today exactly as Parking Overview's Collected today does", () => {
    expect(resolveParkingWindow({ period: 'today' }, NOW)).toEqual({
      period: 'today',
      from: '2026-12-04',
      to: '2026-12-04',
      range: { gte: manilaDayStart(NOW) },
      label: 'today, Dec 4, 2026',
    });
  });

  it('means today when nothing is named, and a custom range when only dates are', () => {
    expect(resolveParkingWindow({}, NOW).period).toBe('today');
    // "Since Nov 2" runs to today; "on Nov 2" is that day alone.
    expect(resolveParkingWindow({ from: '2026-11-02' }, NOW)).toMatchObject({
      period: 'custom',
      from: '2026-11-02',
      to: '2026-12-04',
    });
    expect(resolveParkingWindow({ to: '2026-11-02' }, NOW)).toMatchObject({ from: '2026-11-02', to: '2026-11-02' });
  });

  it('turns over at Manila midnight, not UTC midnight', () => {
    const lateFriday = new Date('2026-12-04T17:00:00.000Z'); // 1:00 AM Saturday in Manila
    expect(resolveParkingWindow({ period: 'today' }, lateFriday)).toMatchObject({
      from: '2026-12-05',
      range: { gte: manilaMidnight('2026-12-05') },
    });
  });

  it('closes yesterday at midnight', () => {
    expect(resolveParkingWindow({ period: 'yesterday' }, NOW)).toMatchObject({
      from: '2026-12-03',
      to: '2026-12-03',
      range: { gte: manilaMidnight('2026-12-03'), lt: manilaMidnight('2026-12-04') },
      label: 'yesterday, Dec 3, 2026',
    });
  });

  it('starts the week on Monday and the month on the 1st, both open to now', () => {
    expect(resolveParkingWindow({ period: 'this_week' }, NOW)).toMatchObject({
      from: '2026-11-30',
      to: '2026-12-04',
      range: { gte: manilaMidnight('2026-11-30') },
      label: 'this week, Nov 30, 2026 to Dec 4, 2026',
    });
    expect(resolveParkingWindow({ period: 'this_month' }, NOW)).toMatchObject({
      from: '2026-12-01',
      range: { gte: manilaMidnight('2026-12-01') },
    });
    const sunday = new Date('2026-12-06T03:00:00.000Z');
    expect(resolveParkingWindow({ period: 'this_week' }, sunday).from).toBe('2026-11-30');
  });

  it('reads a custom range as whole Manila days, swapped when reversed and clamped to today', () => {
    expect(resolveParkingWindow({ period: 'custom', from: '2026-11-01', to: '2026-11-30' }, NOW)).toMatchObject({
      range: { gte: manilaMidnight('2026-11-01'), lt: manilaMidnight('2026-12-01') },
      label: 'Nov 1, 2026 to Nov 30, 2026',
    });
    expect(resolveParkingWindow({ from: '2026-11-30', to: '2026-11-01' }, NOW)).toMatchObject({
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(resolveParkingWindow({ from: '2026-12-01', to: '2027-01-31' }, NOW)).toMatchObject({
      to: '2026-12-04',
      range: { gte: manilaMidnight('2026-12-01') },
    });
  });

  it('reads at most 366 days', () => {
    expect(resolveParkingWindow({ from: '2020-01-01', to: '2026-11-30' }, NOW).from).toBe('2025-11-30');
  });
});
