import { AnnouncementAudience } from '@prisma/client';

import { matchesWhere } from '../../core/database/in-memory-where.fixture';
import {
  ANNOUNCEMENT_STATUSES,
  announcementStatusOf,
  announcementStatusWhere,
  residentAnnouncementWhere,
} from './announcement-status';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const TODAY = day('2026-12-27');
const PUBLISHED = new Date('2026-12-20T02:00:00.000Z');

const notice = (over: Record<string, unknown> = {}) => ({
  id: 'notice',
  audience: AnnouncementAudience.ORGANIZATION as AnnouncementAudience,
  propertyId: null as string | null,
  units: [] as { unitId: string }[],
  publishedAt: PUBLISHED as Date | null,
  expiresOn: null as Date | null,
  removedAt: null as Date | null,
  ...over,
});

describe('announcement status', () => {
  const cases = [
    ['DRAFT', notice({ publishedAt: null })],
    ['DRAFT', notice({ publishedAt: null, expiresOn: day('2026-12-01') })],
    ['ACTIVE', notice()],
    ['ACTIVE', notice({ expiresOn: day('2026-12-28') })],
    ['ACTIVE', notice({ expiresOn: TODAY })],
    ['EXPIRED', notice({ expiresOn: day('2026-12-26') })],
    ['REMOVED', notice({ removedAt: PUBLISHED })],
    ['REMOVED', notice({ removedAt: PUBLISHED, expiresOn: day('2026-12-01') })],
    ['REMOVED', notice({ removedAt: PUBLISHED, publishedAt: null })],
  ] as const;

  it.each(cases)('reads %s from the dates, the last day included', (status, row) => {
    expect(announcementStatusOf(row, TODAY)).toBe(status);
  });

  it.each(cases)('files a %s notice under that filter and no other', (status, row) => {
    const matching = ANNOUNCEMENT_STATUSES.filter((candidate) =>
      matchesWhere(row, announcementStatusWhere(candidate, TODAY)),
    );
    expect(matching).toEqual([status]);
  });
});

describe('what a resident can read', () => {
  const homes = { propertyIds: ['tower-a'], unitIds: ['1a'] };
  const reads = (row: ReturnType<typeof notice>, from = homes) =>
    matchesWhere(row, residentAnnouncementWhere(from, TODAY));
  const atProperty = (propertyId: string) => notice({ audience: AnnouncementAudience.PROPERTY, propertyId });
  const atUnits = (...unitIds: string[]) =>
    notice({ audience: AnnouncementAudience.UNITS, propertyId: 'tower-a', units: unitIds.map((unitId) => ({ unitId })) });

  it('gets notices for everyone, for their property, and for their unit', () => {
    expect(reads(notice())).toBe(true);
    expect(reads(atProperty('tower-a'))).toBe(true);
    expect(reads(atUnits('1a', '1b'))).toBe(true);
  });

  it('gets none for another property or another unit in the same one', () => {
    expect(reads(atProperty('tower-b'))).toBe(false);
    expect(reads(atUnits('1b'))).toBe(false);
  });

  it('never reads a units notice that names no unit as one for the whole property', () => {
    expect(reads(atUnits())).toBe(false);
  });

  it('gets only the organization-wide ones without a home', () => {
    const nowhere = { propertyIds: [], unitIds: [] };
    expect(reads(notice(), nowhere)).toBe(true);
    expect(reads(atProperty('tower-a'), nowhere)).toBe(false);
    expect(reads(atUnits('1a'), nowhere)).toBe(false);
  });

  it.each([
    ['draft', { publishedAt: null }],
    ['expired', { expiresOn: day('2026-12-26') }],
    ['removed', { removedAt: PUBLISHED }],
  ])('never gets a notice that is %s', (_state, dates) => {
    expect(reads(notice(dates))).toBe(false);
  });
});
