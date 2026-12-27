import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AnnouncementAudience, AuditAction, Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditEventsService } from '../audit-events/audit-events.service';
import { MAX_ANNOUNCEMENT_TITLE_LENGTH } from './announcement.constants';
import { ANNOUNCEMENT_ERRORS, AnnouncementsService } from './announcements.service';
import { CreateAnnouncementDTO } from './dto/create-announcement.dto';

const TODAY = new Date('2026-12-27T00:00:00.000Z');
const TOWER_A = '3f0f3c5e-54a5-4a3e-9d55-0a3b3d4c1a01';
const UNIT_1A = '3f0f3c5e-54a5-4a3e-9d55-0a3b3d4c1a02';
const UNIT_1B = '3f0f3c5e-54a5-4a3e-9d55-0a3b3d4c1a03';

jest.mock('../../common/utils/date.util', () => ({
  ...jest.requireActual<object>('../../common/utils/date.util'),
  dateOnlyToday: () => TODAY,
}));

describe('AnnouncementsService', () => {
  const tx = {
    $executeRaw: jest.fn(),
    announcement: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    property: { count: jest.fn() },
    unit: { count: jest.fn() },
  };
  const prisma = { $transaction: jest.fn() };
  const audit = { record: jest.fn() };
  const service = new AnnouncementsService(
    prisma as unknown as PrismaService,
    { client: {}, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
    audit as unknown as AuditEventsService,
  );

  const staff = { id: 'staff-1', name: 'Sam Staff', email: 'sam@example.com' };
  const everyone = { title: 'Water interruption', body: 'No water from 9 AM to noon.', audience: AnnouncementAudience.ORGANIZATION };
  const forTower = { ...everyone, audience: AnnouncementAudience.PROPERTY, propertyId: TOWER_A };
  const forUnits = { ...forTower, audience: AnnouncementAudience.UNITS, unitIds: [UNIT_1A, UNIT_1B] };

  const row = {
    id: 'notice-1',
    ...everyone,
    organizationId: 'org-1',
    propertyId: null as string | null,
    property: null as { id: string; name: string } | null,
    units: [] as { unit: { id: string; unitNo: string } }[],
    publishedAt: null as Date | null,
    expiresOn: null as Date | null,
    editedAt: null as Date | null,
    removedAt: null as Date | null,
    createdAt: TODAY,
    updatedAt: TODAY,
  };
  const published = { ...row, publishedAt: new Date('2026-12-20T02:00:00.000Z') };

  function recorded() {
    expect(audit.record).toHaveBeenCalledTimes(1);
    return (audit.record.mock.calls[0] as [unknown, { action: AuditAction; before?: object; after?: object }])[1];
  }

  function written(): Prisma.AnnouncementUpdateArgs['data'] {
    expect(tx.announcement.update).toHaveBeenCalledTimes(1);
    return (tx.announcement.update.mock.calls[0] as [Prisma.AnnouncementUpdateArgs])[0].data;
  }

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation((run: (client: typeof tx) => Promise<unknown>) => run(tx));
    tx.property.count.mockResolvedValue(1);
    tx.unit.count.mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
      Promise.resolve(where.id.in.length),
    );
    tx.announcement.create.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...row, ...data, units: [] }));
    tx.announcement.update.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...row, ...data, units: [] }));
  });

  describe('create', () => {
    it('saves a draft no resident sees unless it is asked to publish', async () => {
      const draft = await service.createAnnouncement(everyone, staff);

      expect(draft).toMatchObject({ status: 'DRAFT', publishedAt: null });
      expect(recorded().action).toBe(AuditAction.ANNOUNCEMENT_CREATED);
    });

    it('publishes right away with one audit entry', async () => {
      const notice = await service.createAnnouncement({ ...everyone, publish: true, expiresOn: '2026-12-27' }, staff);

      expect(notice).toMatchObject({ status: 'ACTIVE', expiresOn: '2026-12-27' });
      expect(recorded()).toMatchObject({
        action: AuditAction.ANNOUNCEMENT_PUBLISHED,
        after: { title: 'Water interruption', shownTo: 'Every property', expiresOn: '2026-12-27' },
      });
    });

    it('writes the unit rows with their organization', async () => {
      await service.createAnnouncement(forUnits, staff);

      const [{ data }] = tx.announcement.create.mock.calls[0] as [{ data: { units: object } }];
      expect(data.units).toEqual({
        create: [
          { organizationId: 'org-1', unitId: UNIT_1A },
          { organizationId: 'org-1', unitId: UNIT_1B },
        ],
      });
    });

    it.each([
      ['a property notice without a property', { ...forTower, propertyId: undefined }, ANNOUNCEMENT_ERRORS.propertyRequired],
      ['a units notice without units', { ...forUnits, unitIds: [] }, ANNOUNCEMENT_ERRORS.unitsRequired],
      ['an organization-wide notice with a property', { ...everyone, propertyId: TOWER_A }, ANNOUNCEMENT_ERRORS.everyPropertyNamesNone],
      ['a whole-property notice with units', { ...forTower, unitIds: [UNIT_1A] }, ANNOUNCEMENT_ERRORS.propertyNamesNoUnits],
      ['a last day that has passed', { ...everyone, expiresOn: '2026-12-26' }, ANNOUNCEMENT_ERRORS.lastDayPassed],
      ['a day that does not exist', { ...everyone, expiresOn: '2027-02-31' }, ANNOUNCEMENT_ERRORS.notADay],
    ])('refuses %s', async (_label, body, message) => {
      await expect(service.createAnnouncement(body, staff)).rejects.toThrow(new BadRequestException(message));
      expect(tx.announcement.create).not.toHaveBeenCalled();
    });

    it('refuses units that are archived, missing, or at another property', async () => {
      tx.unit.count.mockResolvedValue(1);

      await expect(service.createAnnouncement(forUnits, staff)).rejects.toThrow(ANNOUNCEMENT_ERRORS.unitsNotThere);
      expect(tx.unit.count).toHaveBeenCalledWith({
        where: { id: { in: [UNIT_1A, UNIT_1B] }, propertyId: TOWER_A, OR: [{ isArchived: false }, { id: { in: [] } }] },
      });
      expect(tx.announcement.create).not.toHaveBeenCalled();
    });

    it("refuses a property the organization doesn't have", async () => {
      tx.property.count.mockResolvedValue(0);

      await expect(service.createAnnouncement(forTower, staff)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('edit', () => {
    it('marks a published notice as edited when its words change', async () => {
      tx.announcement.findFirst.mockResolvedValue(published);

      await service.updateAnnouncement('notice-1', { ...everyone, body: 'No water until 3 PM.' }, staff);

      expect(written().editedAt).toBeInstanceOf(Date);
      expect(recorded()).toMatchObject({
        action: AuditAction.ANNOUNCEMENT_EDITED,
        before: { body: 'No water from 9 AM to noon.' },
        after: { body: 'No water until 3 PM.' },
      });
    });

    it('leaves the mark off a draft, and off a notice that only changed its last day', async () => {
      tx.announcement.findFirst.mockResolvedValueOnce(row);
      await service.updateAnnouncement('notice-1', { ...everyone, title: 'Power interruption' }, staff);
      expect(written()).not.toHaveProperty('editedAt');

      tx.announcement.update.mockClear();
      tx.announcement.findFirst.mockResolvedValueOnce(published);
      await service.updateAnnouncement('notice-1', { ...everyone, expiresOn: '2026-12-30' }, staff);
      expect(written()).not.toHaveProperty('editedAt');
    });

    it('takes away a last day that is left out, and replaces the units', async () => {
      tx.announcement.findFirst.mockResolvedValue({ ...published, expiresOn: new Date('2026-12-30T00:00:00.000Z') });

      await service.updateAnnouncement('notice-1', forUnits, staff);

      expect(written()).toMatchObject({ expiresOn: null, audience: 'UNITS', units: { deleteMany: {} } });
    });

    it('writes no audit entry when nothing changed', async () => {
      tx.announcement.findFirst.mockResolvedValue(published);

      await service.updateAnnouncement('notice-1', everyone, staff);

      expect(audit.record).not.toHaveBeenCalled();
    });

    it('rewords an expired notice as it stands, but moves its last day only to today or later', async () => {
      const expired = { ...published, expiresOn: new Date('2026-12-24T00:00:00.000Z') };
      tx.announcement.findFirst.mockResolvedValue(expired);

      await expect(
        service.updateAnnouncement('notice-1', { ...everyone, title: 'Water is back', expiresOn: '2026-12-24' }, staff),
      ).resolves.toMatchObject({ title: 'Water is back' });
      await expect(
        service.updateAnnouncement('notice-1', { ...everyone, expiresOn: '2026-12-25' }, staff),
      ).rejects.toThrow(ANNOUNCEMENT_ERRORS.lastDayPassed);
    });
  });

  describe('publish and remove', () => {
    it('publishes a draft and takes the row lock first', async () => {
      tx.announcement.findFirst.mockResolvedValue(row);

      await expect(service.publishAnnouncement('notice-1', staff)).resolves.toMatchObject({ status: 'ACTIVE' });

      const [lock] = tx.$executeRaw.mock.invocationCallOrder.slice(-1);
      expect(lock).toBeLessThan(tx.announcement.findFirst.mock.invocationCallOrder[0]);
      expect(recorded().action).toBe(AuditAction.ANNOUNCEMENT_PUBLISHED);
    });

    it('refuses to publish a draft whose last day has passed', async () => {
      tx.announcement.findFirst.mockResolvedValue({ ...row, expiresOn: new Date('2026-12-26T00:00:00.000Z') });

      await expect(service.publishAnnouncement('notice-1', staff)).rejects.toThrow(ANNOUNCEMENT_ERRORS.lastDayPassed);
      expect(tx.announcement.update).not.toHaveBeenCalled();
    });

    it('removes a notice for good, keeping what it said in the audit log', async () => {
      tx.announcement.findFirst.mockResolvedValue(published);

      await expect(service.removeAnnouncement('notice-1', staff)).resolves.toMatchObject({ status: 'REMOVED' });
      expect(recorded()).toMatchObject({
        action: AuditAction.ANNOUNCEMENT_REMOVED,
        before: { title: 'Water interruption', body: 'No water from 9 AM to noon.' },
      });
    });

    it('changes nothing on a notice that is already published or removed', async () => {
      tx.announcement.findFirst.mockResolvedValueOnce(published);
      await expect(service.publishAnnouncement('notice-1', staff)).rejects.toBeInstanceOf(ConflictException);

      tx.announcement.findFirst.mockResolvedValue({ ...published, removedAt: TODAY });
      await expect(service.publishAnnouncement('notice-1', staff)).rejects.toBeInstanceOf(ConflictException);
      await expect(service.updateAnnouncement('notice-1', everyone, staff)).rejects.toBeInstanceOf(ConflictException);
      await expect(service.removeAnnouncement('notice-1', staff)).rejects.toBeInstanceOf(ConflictException);
      expect(tx.announcement.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it("answers 404 for a notice this organization doesn't have", async () => {
      tx.announcement.findFirst.mockResolvedValue(null);

      await expect(service.removeAnnouncement('notice-1', staff)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});

describe('CreateAnnouncementDTO', () => {
  const fieldsRefused = async (over: Record<string, unknown>) => {
    const valid = { title: 'Lift maintenance', body: 'Use the stairs on Monday.', audience: 'ORGANIZATION' };
    const errors = await validate(plainToInstance(CreateAnnouncementDTO, { ...valid, ...over }));
    return errors.map((error) => error.property);
  };

  it('takes a notice with only a title, a message, and an audience', async () => {
    await expect(fieldsRefused({})).resolves.toEqual([]);
    await expect(fieldsRefused({ expiresOn: null, propertyId: null })).resolves.toEqual([]);
  });

  it.each([
    ['title', '   '],
    ['title', 'x'.repeat(MAX_ANNOUNCEMENT_TITLE_LENGTH + 1)],
    ['body', ''],
    ['audience', 'EVERYONE'],
    ['propertyId', 'tower-a'],
    ['unitIds', [UNIT_1A, UNIT_1A]],
    ['expiresOn', '12/27/2026'],
    ['publish', 'yes'],
  ])('refuses a bad %s', async (field, value) => {
    await expect(fieldsRefused({ [field]: value })).resolves.toEqual([field]);
  });
});
