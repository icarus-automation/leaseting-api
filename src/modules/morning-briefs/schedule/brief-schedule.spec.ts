import { DEFAULT_BRIEF_SETTINGS, briefDue, localClock, localDay, settingsOrDefault } from './brief-schedule';

const MANILA = { enabled: true, sendTime: '06:00', timeZone: 'Asia/Manila' };

describe('briefDue', () => {
  it('is not due before the send time in the organization time zone', () => {
    // 05:45 in Manila.
    const { due, clock } = briefDue(MANILA, new Date('2026-12-03T21:45:00.000Z'));
    expect(due).toBe(false);
    expect(clock).toEqual({ date: '2026-12-04', time: '05:45' });
  });

  it('is due from the send time on, for the local date', () => {
    expect(briefDue(MANILA, new Date('2026-12-03T22:00:00.000Z'))).toEqual({
      due: true,
      clock: { date: '2026-12-04', time: '06:00' },
    });
    expect(briefDue(MANILA, new Date('2026-12-04T15:59:00.000Z')).due).toBe(true);
  });

  it('reads the clock in the organization time zone, not the server one', () => {
    const now = new Date('2026-12-04T11:00:00.000Z');
    // 19:00 in Manila, 06:00 in New York.
    expect(briefDue(MANILA, now).due).toBe(true);
    expect(briefDue({ ...MANILA, timeZone: 'America/New_York' }, now)).toEqual({
      due: true,
      clock: { date: '2026-12-04', time: '06:00' },
    });
    expect(briefDue({ ...MANILA, timeZone: 'America/Los_Angeles' }, now).due).toBe(false);
  });

  it('follows a changed send time the same day', () => {
    // 07:30 in Manila: due at 07:15, not yet at 08:00.
    const now = new Date('2026-12-03T23:30:00.000Z');
    expect(briefDue({ ...MANILA, sendTime: '07:15' }, now).due).toBe(true);
    expect(briefDue({ ...MANILA, sendTime: '08:00' }, now).due).toBe(false);
  });

  it('is never due while the brief is turned off', () => {
    expect(briefDue({ ...MANILA, enabled: false }, new Date('2026-12-04T03:00:00.000Z')).due).toBe(false);
  });

  it('treats midnight as 00:00, not 24:00', () => {
    expect(localClock(new Date('2026-12-03T16:00:00.000Z'), 'Asia/Manila')).toEqual({
      date: '2026-12-04',
      time: '00:00',
    });
  });
});

describe('localDay', () => {
  it('is the local date at UTC midnight, as the date columns store it', () => {
    expect(localDay({ date: '2026-12-04', time: '06:00' }).toISOString()).toBe('2026-12-04T00:00:00.000Z');
  });
});

describe('settingsOrDefault', () => {
  it('turns the brief on at 6:00 AM Manila time for an organization that never saved settings', () => {
    expect(settingsOrDefault(null)).toEqual({ enabled: true, sendTime: '06:00', timeZone: 'Asia/Manila' });
    expect(settingsOrDefault(null)).not.toBe(DEFAULT_BRIEF_SETTINGS);
  });

  it("keeps an organization's own settings", () => {
    const own = { enabled: false, sendTime: '07:30', timeZone: 'Asia/Singapore' };
    expect(settingsOrDefault(own)).toEqual(own);
  });

  it('falls back field by field when a stored value is unusable', () => {
    expect(settingsOrDefault({ enabled: true, sendTime: '7am', timeZone: 'Mars/Olympus' })).toEqual({
      enabled: true,
      sendTime: '06:00',
      timeZone: 'Asia/Manila',
    });
  });
});
