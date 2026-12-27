import type { MorningBriefGenerator } from '../brief/morning-brief-generator.service';
import { DEFAULT_BRIEF_SETTINGS } from './brief-schedule';
import { MorningBriefRefresher, REFRESH_MIN_GAP_MS, REFRESH_SETTLE_MS } from './morning-brief-refresher.service';

describe('MorningBriefRefresher', () => {
  const generator = { settingsFor: jest.fn(), syncBriefs: jest.fn() };
  let refresher: MorningBriefRefresher;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-04T01:00:00.000Z'));
    jest.clearAllMocks();
    generator.settingsFor.mockResolvedValue({ ...DEFAULT_BRIEF_SETTINGS });
    generator.syncBriefs.mockResolvedValue([]);
    refresher = new MorningBriefRefresher(generator as unknown as MorningBriefGenerator);
  });

  afterEach(() => {
    refresher.onModuleDestroy();
    jest.useRealTimers();
  });

  it('checks the briefs of today once for changes made together, without writing new ones', async () => {
    refresher.recordsChanged('org-1');
    refresher.recordsChanged('org-1');
    expect(generator.syncBriefs).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(REFRESH_SETTLE_MS);

    expect(generator.syncBriefs).toHaveBeenCalledTimes(1);
    expect(generator.syncBriefs).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({ today: new Date('2026-12-04T00:00:00.000Z'), timeZone: 'Asia/Manila' }),
      expect.objectContaining({ createMissing: false }),
    );
  });

  it('spaces out the checks of a busy organization, but never drops the last change', async () => {
    refresher.recordsChanged('org-1');
    await jest.advanceTimersByTimeAsync(REFRESH_SETTLE_MS);
    refresher.recordsChanged('org-1');

    await jest.advanceTimersByTimeAsync(REFRESH_MIN_GAP_MS - 1);
    expect(generator.syncBriefs).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(generator.syncBriefs).toHaveBeenCalledTimes(2);
  });

  it('keeps organizations apart', async () => {
    refresher.recordsChanged('org-1');
    refresher.recordsChanged('org-2');
    await jest.advanceTimersByTimeAsync(REFRESH_SETTLE_MS);

    expect(generator.syncBriefs.mock.calls.map(([organizationId]: unknown[]) => organizationId)).toEqual(['org-1', 'org-2']);
  });

  it('leaves an organization that turned the brief off alone', async () => {
    generator.settingsFor.mockResolvedValue({ ...DEFAULT_BRIEF_SETTINGS, enabled: false });
    refresher.recordsChanged('org-1');
    await jest.advanceTimersByTimeAsync(REFRESH_SETTLE_MS);

    expect(generator.syncBriefs).not.toHaveBeenCalled();
  });

  it('survives a failed check and runs the next one', async () => {
    generator.syncBriefs.mockRejectedValueOnce(new Error('database went away'));
    refresher.recordsChanged('org-1');
    await jest.advanceTimersByTimeAsync(REFRESH_SETTLE_MS);
    refresher.recordsChanged('org-1');
    await jest.advanceTimersByTimeAsync(REFRESH_MIN_GAP_MS);

    expect(generator.syncBriefs).toHaveBeenCalledTimes(2);
  });
});
