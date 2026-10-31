import { MEMBER_ACTIVITY_INTERVAL_MS, MemberActivityService } from './member-activity.service';

describe('MemberActivityService', () => {
  const setup = () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    return { updateMany, service: new MemberActivityService({ member: { updateMany } } as never) };
  };

  const at = (ms: number) => new Date(Date.UTC(2026, 9, 31, 8) + ms);

  it('records the request time on the membership in that organization, skipping a fresh row', async () => {
    const { updateMany, service } = setup();

    await service.recordActivity('user-1', 'org-1', at(0));

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        organizationId: 'org-1',
        OR: [{ lastActiveAt: null }, { lastActiveAt: { lt: at(-MEMBER_ACTIVITY_INTERVAL_MS) } }],
      },
      data: { lastActiveAt: at(0) },
    });
  });

  it('writes at most once per interval for the same person and organization', async () => {
    const { updateMany, service } = setup();

    await service.recordActivity('user-1', 'org-1', at(0));
    await service.recordActivity('user-1', 'org-1', at(60_000));
    await service.recordActivity('user-1', 'org-1', at(MEMBER_ACTIVITY_INTERVAL_MS));

    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it('tracks each organization and person on their own', async () => {
    const { updateMany, service } = setup();

    await service.recordActivity('user-1', 'org-1', at(0));
    await service.recordActivity('user-1', 'org-2', at(0));
    await service.recordActivity('user-2', 'org-1', at(0));

    expect(updateMany).toHaveBeenCalledTimes(3);
  });
});
