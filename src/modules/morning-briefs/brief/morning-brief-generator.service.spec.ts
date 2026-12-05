import { MorningBriefWriter, Prisma, PropertyMode } from '@prisma/client';

import type { AiService } from '../../../core/ai/ai.service';
import type { PrismaService } from '../../../core/database/prisma.service';
import { attentionItem, attentionReport, overdueRent } from '../attention/attention.fixture';
import { loadAttention } from '../attention/attention.query';
import type { PropertyAttention } from '../attention/attention.types';
import { attentionFingerprint } from './brief-content';
import { MorningBriefGenerator } from './morning-brief-generator.service';
import { describeResolutions } from './resolutions';

jest.mock('../attention/attention.query', () => ({
  ...jest.requireActual<typeof import('../attention/attention.query')>('../attention/attention.query'),
  loadAttention: jest.fn(),
}));
jest.mock('./resolutions', () => ({ describeResolutions: jest.fn() }));

const db = {
  property: { findMany: jest.fn() },
  morningBriefSettings: { findUnique: jest.fn() },
  morningBrief: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    upsert: jest.fn(),
    findUniqueOrThrow: jest.fn(),
  },
};
jest.mock('../../../core/database/tenant-context', () => ({ withTenantContext: jest.fn(() => db) }));

const loadAttentionMock = jest.mocked(loadAttention);
const ORG = 'org-1';
const PROPERTY = { id: 'prop-1', name: 'Brickstone Residences', mode: PropertyMode.RENTAL };
const CLOCK = { today: new Date('2026-12-04T00:00:00.000Z'), now: new Date('2026-12-03T22:00:00.000Z') };
const OPTIONS = { createMissing: true, modelTimeoutMs: 1_000 };

function storedBrief(report: PropertyAttention, overrides: Record<string, unknown> = {}) {
  return {
    id: 'brief-1',
    organizationId: ORG,
    propertyId: report.propertyId,
    briefDate: CLOCK.today,
    headline: 'Stored headline.',
    content: { propertyName: report.propertyName, counts: report.counts, items: [], overflow: [], resolved: [] },
    fingerprint: attentionFingerprint(report),
    writer: MorningBriefWriter.TEMPLATE,
    generatedAt: new Date(CLOCK.now.getTime() - 60 * 60 * 1000),
    ...overrides,
  };
}

function build(optionalObject: jest.Mock = jest.fn().mockResolvedValue(null)) {
  const ai = { optionalObject } as unknown as AiService;
  return { generator: new MorningBriefGenerator({} as PrismaService, ai), optionalObject };
}

const lateRent = attentionReport([attentionItem('late', overdueRent('late', 12))]);

beforeEach(() => {
  db.property.findMany.mockResolvedValue([PROPERTY]);
  db.morningBrief.findMany.mockResolvedValue([]);
  db.morningBrief.findFirst.mockResolvedValue(null);
  db.morningBrief.upsert.mockImplementation(({ create }) => Promise.resolve({ id: 'brief-1', ...create }));
  jest.mocked(describeResolutions).mockResolvedValue([]);
  // One report per property asked for, like the real query.
  loadAttentionMock.mockImplementation((_client, properties) => Promise.resolve(properties.map(() => lateRent)));
});

afterEach(() => jest.clearAllMocks());

describe('MorningBriefGenerator.syncBriefs', () => {
  it('writes the same items in template wording when the model call fails', async () => {
    const { generator, optionalObject } = build();

    const [brief] = await generator.syncBriefs(ORG, CLOCK, OPTIONS);

    expect(optionalObject).toHaveBeenCalledTimes(1);
    expect(brief.writer).toBe(MorningBriefWriter.TEMPLATE);
    expect(brief.headline).toBe('1 overdue bill needs your attention today.');
    expect(brief.content).toMatchObject({
      propertyName: 'Brickstone Residences',
      items: [{ key: 'bill:late', why: '₱18,000 is 12 days past due.', link: { type: 'bill', id: 'late' } }],
    });
    expect(brief.fingerprint).toBe(attentionFingerprint(lateRent));
  });

  it("marks a brief as Kit's when it uses Kit's sentences", async () => {
    const { generator } = build(
      jest.fn().mockResolvedValue({
        headline: 'Rent at Brickstone Residences is 12 days late.',
        items: [{ key: 'bill:late', why: '₱18,000 still unpaid after 12 days.' }],
      }),
    );

    const [brief] = await generator.syncBriefs(ORG, CLOCK, OPTIONS);

    expect(brief.writer).toBe(MorningBriefWriter.KIT);
    expect(brief.headline).toBe('Rent at Brickstone Residences is 12 days late.');
  });

  it('does not call the model for a property with nothing to list', async () => {
    loadAttentionMock.mockResolvedValue([attentionReport([])]);
    const { generator, optionalObject } = build();

    const [brief] = await generator.syncBriefs(ORG, CLOCK, OPTIONS);

    expect(optionalObject).not.toHaveBeenCalled();
    expect(brief.headline).toBe('Nothing needs your attention at Brickstone Residences today.');
  });

  it('keeps a brief whose facts have not changed', async () => {
    const stored = storedBrief(lateRent);
    db.morningBrief.findMany.mockResolvedValue([stored]);
    const { generator, optionalObject } = build();

    await expect(generator.syncBriefs(ORG, CLOCK, OPTIONS)).resolves.toEqual([stored]);
    expect(db.morningBrief.upsert).not.toHaveBeenCalled();
    expect(optionalObject).not.toHaveBeenCalled();
  });

  it('writes the brief again when an item on it changes', async () => {
    db.morningBrief.findMany.mockResolvedValue([storedBrief(lateRent, { fingerprint: 'stale' })]);
    const { generator } = build();

    await generator.syncBriefs(ORG, CLOCK, OPTIONS);

    const update: unknown = expect.objectContaining({ fingerprint: attentionFingerprint(lateRent) });
    expect(db.morningBrief.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { propertyId_briefDate: { propertyId: PROPERTY.id, briefDate: CLOCK.today } },
        update,
      }),
    );
  });

  it('writes again on refresh, but not twice within the cooldown', async () => {
    const { generator } = build();

    db.morningBrief.findMany.mockResolvedValue([storedBrief(lateRent)]);
    await generator.syncBriefs(ORG, CLOCK, { ...OPTIONS, force: true });
    expect(db.morningBrief.upsert).toHaveBeenCalledTimes(1);

    db.morningBrief.findMany.mockResolvedValue([storedBrief(lateRent, { generatedAt: new Date(CLOCK.now.getTime() - 5_000) })]);
    await generator.syncBriefs(ORG, CLOCK, { ...OPTIONS, force: true });
    expect(db.morningBrief.upsert).toHaveBeenCalledTimes(1);
  });

  it('only keeps existing briefs current when not asked to create missing ones', async () => {
    const { generator } = build();

    await expect(generator.syncBriefs(ORG, CLOCK, { ...OPTIONS, createMissing: false })).resolves.toEqual([]);
    expect(loadAttentionMock).toHaveBeenCalledWith(db, [], CLOCK);
  });

  it('writes each brief once when two callers ask at the same time', async () => {
    const { generator } = build();

    await Promise.all([generator.syncBriefs(ORG, CLOCK, OPTIONS), generator.syncBriefs(ORG, CLOCK, OPTIONS)]);

    expect(db.morningBrief.upsert).toHaveBeenCalledTimes(1);
  });

  it("keeps another server's brief when both wrote it at once", async () => {
    const theirs = storedBrief(lateRent);
    db.morningBrief.upsert.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' }),
    );
    db.morningBrief.findUniqueOrThrow.mockResolvedValue(theirs);
    const { generator } = build();

    await expect(generator.syncBriefs(ORG, CLOCK, OPTIONS)).resolves.toEqual([theirs]);
  });

  it("carries what left the list since yesterday's brief into Resolved", async () => {
    const yesterday = { content: { propertyName: 'Brickstone Residences', items: [{ key: 'bill:old' }], resolved: [] } };
    db.morningBrief.findFirst.mockResolvedValue(yesterday);
    jest.mocked(describeResolutions).mockResolvedValue([
      { key: 'bill:old', kind: 'overdue_bill', title: 'Rent · Unit 2A', outcome: 'Paid.', link: { type: 'bill', id: 'old' } },
    ]);
    const { generator } = build();

    const [brief] = await generator.syncBriefs(ORG, CLOCK, OPTIONS);

    expect(db.morningBrief.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { propertyId: PROPERTY.id, briefDate: { lt: CLOCK.today } } }),
    );
    expect(brief.content).toMatchObject({ resolved: [{ key: 'bill:old', outcome: 'Paid.' }] });
  });
});

describe('MorningBriefGenerator.settingsFor', () => {
  it('reads the defaults for an organization that never saved settings', async () => {
    db.morningBriefSettings.findUnique.mockResolvedValue(null);
    await expect(build().generator.settingsFor(ORG)).resolves.toEqual({
      enabled: true,
      sendTime: '06:00',
      timeZone: 'Asia/Manila',
    });
  });
});
