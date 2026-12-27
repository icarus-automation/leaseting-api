import { MorningBrief, MorningBriefWriter } from '@prisma/client';

import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import type { PrismaService } from '../../core/database/prisma.service';
import type { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import type { MorningBriefGenerator } from './brief/morning-brief-generator.service';
import { MorningBriefsService } from './morning-briefs.service';
import { DEFAULT_BRIEF_SETTINGS } from './schedule/brief-schedule';

const ORG = 'org-1';
const USER = 'user-1';
const TODAY = new Date('2026-12-04T00:00:00.000Z');
// 9:00 AM and 5:00 AM in Manila: after and before the default send time.
const AFTER_SEND_TIME = new Date('2026-12-04T01:00:00.000Z');
const BEFORE_SEND_TIME = new Date('2026-12-03T21:00:00.000Z');

const brief = (propertyId: string): MorningBrief => ({
  id: `brief-${propertyId}`,
  organizationId: ORG,
  propertyId,
  briefDate: TODAY,
  headline: `Brief of ${propertyId}.`,
  content: { propertyName: propertyId, counts: {}, items: [], overflow: [], resolved: [] },
  fingerprint: 'stored',
  writer: MorningBriefWriter.KIT,
  generatedAt: TODAY,
  createdAt: TODAY,
  updatedAt: TODAY,
});

describe('MorningBriefsService.list', () => {
  const db = {
    property: { findMany: jest.fn() },
    morningBrief: { findMany: jest.fn() },
    morningBriefRead: { findMany: jest.fn() },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn((reads: Promise<unknown>[]) => Promise.all(reads)),
  };
  const generator = { settingsFor: jest.fn(), syncBriefs: jest.fn() };
  const service = new MorningBriefsService(
    { organizationId: ORG } as TenantPrismaService,
    db as unknown as PrismaService,
    propertyScopeServiceFor(),
    generator as unknown as MorningBriefGenerator,
  );

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(AFTER_SEND_TIME);
    generator.settingsFor.mockResolvedValue({ ...DEFAULT_BRIEF_SETTINGS });
    db.property.findMany.mockResolvedValue([{ id: 'annex' }, { id: 'tower' }]);
    db.morningBrief.findMany.mockResolvedValue([brief('tower'), brief('annex')]);
    db.morningBriefRead.findMany.mockResolvedValue([{ briefId: 'brief-tower', readAt: AFTER_SEND_TIME }]);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('serves the stored briefs in property order, without checking the live records', async () => {
    const response = await service.list(USER);

    expect(response).toMatchObject({ date: '2026-12-04', due: true });
    expect(response.briefs.map(({ propertyId, readAt }) => [propertyId, readAt])).toEqual([
      ['annex', null],
      ['tower', AFTER_SEND_TIME],
    ]);
    expect(generator.syncBriefs).not.toHaveBeenCalled();
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('writes only the briefs still missing once they are due', async () => {
    db.morningBrief.findMany.mockResolvedValue([brief('tower')]);
    generator.syncBriefs.mockResolvedValue([brief('annex')]);

    const response = await service.list(USER);

    expect(generator.syncBriefs).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ today: TODAY }),
      expect.objectContaining({ propertyIds: ['annex'], createMissing: true }),
    );
    expect(response.briefs.map(({ propertyId }) => propertyId)).toEqual(['annex', 'tower']);
  });

  it('shows only a brief asked for early before the send time', async () => {
    jest.setSystemTime(BEFORE_SEND_TIME);
    db.morningBrief.findMany.mockResolvedValue([brief('tower')]);

    const response = await service.list(USER);

    expect(response.due).toBe(false);
    expect(response.briefs.map(({ propertyId }) => propertyId)).toEqual(['tower']);
    expect(generator.syncBriefs).not.toHaveBeenCalled();
  });

  it('reads nothing when the brief is turned off', async () => {
    generator.settingsFor.mockResolvedValue({ ...DEFAULT_BRIEF_SETTINGS, enabled: false });

    await expect(service.list(USER)).resolves.toMatchObject({ enabled: false, briefs: [] });
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
