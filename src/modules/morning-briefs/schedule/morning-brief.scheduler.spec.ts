import type { PrismaService } from '../../../core/database/prisma.service';
import type { MorningBriefGenerator } from '../brief/morning-brief-generator.service';
import type { BriefSettings } from './brief-schedule';
import { MorningBriefScheduler } from './morning-brief.scheduler';

const SETTINGS: Record<string, BriefSettings> = {
  manila: { enabled: true, sendTime: '06:00', timeZone: 'Asia/Manila' },
  manilaLate: { enabled: true, sendTime: '08:00', timeZone: 'Asia/Manila' },
  off: { enabled: false, sendTime: '06:00', timeZone: 'Asia/Manila' },
  newYork: { enabled: true, sendTime: '06:00', timeZone: 'America/New_York' },
};
// 06:00 in Manila on Dec 4; 17:00 on Dec 3 in New York.
const SIX_AM_MANILA = new Date('2026-12-03T22:00:00.000Z');

function build(ids: string[]) {
  const prisma = { organization: { findMany: jest.fn().mockResolvedValue(ids.map((id) => ({ id }))) } };
  const generator = {
    settingsFor: jest.fn((id: string) => Promise.resolve(SETTINGS[id])),
    syncBriefs: jest.fn<Promise<unknown[]>, [string, { today: Date }]>().mockResolvedValue([]),
  };
  const scheduler = new MorningBriefScheduler(
    prisma as unknown as PrismaService,
    generator as unknown as MorningBriefGenerator,
  );
  return { scheduler, generator };
}

describe('MorningBriefScheduler.runDueOrganizations', () => {
  it('writes briefs only for organizations whose local send time has passed, each on its own local date', async () => {
    const { scheduler, generator } = build(['manila', 'manilaLate', 'off', 'newYork']);

    await expect(scheduler.runDueOrganizations(SIX_AM_MANILA)).resolves.toBe(2);

    expect(generator.syncBriefs.mock.calls.map(([id, clock]) => [id, clock.today.toISOString()])).toEqual([
      ['manila', '2026-12-04T00:00:00.000Z'],
      // 17:00 on Dec 3 in New York: that day's brief is due, not Dec 4's.
      ['newYork', '2026-12-03T00:00:00.000Z'],
    ]);
    expect(generator.syncBriefs).toHaveBeenCalledWith(
      'manila',
      { today: new Date('2026-12-04T00:00:00.000Z'), now: SIX_AM_MANILA, timeZone: 'Asia/Manila' },
      expect.objectContaining({ createMissing: true }),
    );
  });

  it('waits for the send time in the organization time zone', async () => {
    const { scheduler, generator } = build(['newYork']);
    // 05:45 in New York, 18:45 in Manila.
    await scheduler.runDueOrganizations(new Date('2026-12-04T10:45:00.000Z'));
    expect(generator.syncBriefs).not.toHaveBeenCalled();
  });

  it('never writes for an organization that turned the brief off', async () => {
    const { scheduler, generator } = build(['off']);
    await scheduler.runDueOrganizations(new Date('2026-12-04T04:00:00.000Z'));
    expect(generator.syncBriefs).not.toHaveBeenCalled();
  });

  it('picks up a later send time at the first tick after it', async () => {
    const { scheduler, generator } = build(['manilaLate']);

    await scheduler.runDueOrganizations(new Date('2026-12-03T23:45:00.000Z'));
    expect(generator.syncBriefs).not.toHaveBeenCalled();

    await scheduler.runDueOrganizations(new Date('2026-12-04T00:00:00.000Z'));
    expect(generator.syncBriefs).toHaveBeenCalledTimes(1);
  });

  it('carries on with the other organizations when one fails', async () => {
    const { scheduler, generator } = build(['manila', 'newYork']);
    generator.syncBriefs.mockRejectedValueOnce(new Error('database went away'));

    // 19:00 in Manila, 06:00 in New York: both due.
    await expect(scheduler.runDueOrganizations(new Date('2026-12-04T11:00:00.000Z'))).resolves.toBe(1);
    expect(generator.syncBriefs).toHaveBeenCalledTimes(2);
  });

  it('skips a tick while the previous one is still running', async () => {
    const { scheduler, generator } = build(['manila']);
    let finish: () => void = () => undefined;
    generator.syncBriefs.mockReturnValueOnce(new Promise<unknown[]>((resolve) => (finish = () => resolve([]))));

    const first = scheduler.runDueOrganizations(SIX_AM_MANILA);
    await expect(scheduler.runDueOrganizations(SIX_AM_MANILA)).resolves.toBe(0);
    finish();
    await expect(first).resolves.toBe(1);
  });
});
