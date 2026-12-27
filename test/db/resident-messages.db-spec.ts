import { randomUUID } from 'node:crypto';

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AnnouncementAudience, PropertyMode } from '@prisma/client';

import { dateOnlyToday } from '../../src/common/utils/date.util';
import { limitedTo, propertyScopeServiceFor } from '../../src/core/auth/property-scope.fixture';
import { PropertyScope } from '../../src/core/auth/property-scope';
import { PrismaService } from '../../src/core/database/prisma.service';
import { runInTenantTransaction } from '../../src/core/database/tenant-context';
import { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import { AnnouncementsService } from '../../src/modules/announcements/announcements.service';
import type { CreateAnnouncementDTO } from '../../src/modules/announcements/dto/create-announcement.dto';
import { AuditEventsService } from '../../src/modules/audit-events/audit-events.service';
import { MaintenanceRequestCommentsService } from '../../src/modules/maintenance-requests/maintenance-request-comments.service';
import { MaintenanceRequestsService } from '../../src/modules/maintenance-requests/maintenance-requests.service';
import { PortalAnnouncementsService } from '../../src/modules/portal/announcements/portal-announcements.service';
import type { PortalAccountContext } from '../../src/modules/portal/portal-session.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE = { page: 1, limit: 50 };
const STAFF = { id: 'staff-1', name: 'Sam Staff', email: 'sam@example.com' };
const SECRET = 'Internal: tenant has two unpaid bills';

const inDays = (days: number) => new Date(dateOnlyToday().getTime() + days * DAY_MS);
const isoInDays = (days: number) => inDays(days).toISOString().slice(0, 10);

/**
 * What staff and residents tell each other, against a real Postgres as the
 * app's own role under row-level security: building notices reach only the
 * homes they are for, and a request's thread reaches only its own resident,
 * without the notes staff keep on it.
 */
describe('resident messages (Postgres)', () => {
  const prisma = new PrismaService();
  let home: Awaited<ReturnType<typeof seedOrganization>>;
  let elsewhere: Awaited<ReturnType<typeof seedOrganization>>;

  beforeAll(async () => {
    home = await seedOrganization('Messages home');
    elsewhere = await seedOrganization('Messages elsewhere');
  });

  afterAll(() => prisma.$disconnect());

  describe('building notices', () => {
    const { ORGANIZATION, PROPERTY, UNITS } = AnnouncementAudience;

    const write = (over: Partial<CreateAnnouncementDTO>, organizationId = home.id) =>
      servicesFor(organizationId).announcements.createAnnouncement(
        { title: 'Notice', body: 'Read me.', audience: ORGANIZATION, publish: true, ...over },
        STAFF,
      );
    const readable = async (ctx: PortalAccountContext, id: string) => {
      const { portalAnnouncements } = servicesFor(ctx.organizationId);
      const listed = (await portalAnnouncements.getAnnouncements(ctx, PAGE)).data.some((notice) => notice.id === id);
      const opened = await portalAnnouncements.getAnnouncement(ctx, id).then(
        () => true,
        (error: unknown) => {
          if (error instanceof NotFoundException) return false;
          throw error;
        },
      );
      expect(opened).toBe(listed);
      return opened;
    };
    /** Which residents of either organization can list and open the notice. */
    const readers = async (id: string) => {
      const everyone = { ...home.residents, outsider: elsewhere.residents.ana };
      const names: string[] = [];
      for (const [name, ctx] of Object.entries(everyone)) if (await readable(ctx, id)) names.push(name);
      return names;
    };

    it('reaches every resident of the organization, and nobody of another one', async () => {
      const notice = await write({});

      await expect(readers(notice.id)).resolves.toEqual(['ana', 'ben', 'cara', 'owen', 'past']);
    });

    it('reaches only the residents with a home at the property', async () => {
      const notice = await write({ audience: PROPERTY, propertyId: home.towerA });

      // Owen owns a unit there and rents one at Tower B. The past tenant's lease has ended.
      await expect(readers(notice.id)).resolves.toEqual(['ana', 'ben', 'owen']);
      const atTowerB = await write({ audience: PROPERTY, propertyId: home.towerB });
      await expect(readers(atTowerB.id)).resolves.toEqual(['cara', 'owen']);
    });

    it('reaches only the chosen units, and does not say which others got it', async () => {
      const notice = await write({ audience: UNITS, propertyId: home.towerA, unitIds: [home.units.ana, home.units.past] });

      await expect(readers(notice.id)).resolves.toEqual(['ana']);
      const read = await servicesFor(home.id).portalAnnouncements.getAnnouncement(home.residents.ana, notice.id);
      expect(Object.keys(read).sort()).toEqual(['audience', 'body', 'editedAt', 'expiresOn', 'id', 'publishedAt', 'title']);
    });

    it('is shown through its last day and gone the day after', async () => {
      const notice = await write({ expiresOn: isoInDays(0) });
      const { portalAnnouncements } = servicesFor(home.id);
      const on = (day: Date) => portalAnnouncements.getAnnouncement(home.residents.ana, notice.id, day);

      await expect(on(inDays(0))).resolves.toMatchObject({ id: notice.id, expiresOn: isoInDays(0) });
      await expect(on(inDays(1))).rejects.toBeInstanceOf(NotFoundException);
      const tomorrow = await portalAnnouncements.getAnnouncements(home.residents.ana, PAGE, inDays(1));
      expect(tomorrow.data.map(({ id }) => id)).not.toContain(notice.id);
    });

    it('stays unread as a draft and once it is removed', async () => {
      const { announcements } = servicesFor(home.id);
      const draft = await write({ publish: false });
      await expect(readers(draft.id)).resolves.toEqual([]);

      await announcements.publishAnnouncement(draft.id, STAFF);
      await expect(readable(home.residents.ana, draft.id)).resolves.toBe(true);

      await announcements.removeAnnouncement(draft.id, STAFF);
      await expect(readers(draft.id)).resolves.toEqual([]);
    });

    it('leaves the residents it no longer names when staff change who it is for', async () => {
      const { announcements } = servicesFor(home.id);
      const content = { title: 'Notice', body: 'Read me.' };
      const notice = await write({ audience: UNITS, propertyId: home.towerA, unitIds: [home.units.ana] });

      await announcements.updateAnnouncement(
        notice.id,
        { ...content, audience: UNITS, propertyId: home.towerA, unitIds: [home.units.ben] },
        STAFF,
      );
      await expect(readers(notice.id)).resolves.toEqual(['ben']);

      await announcements.updateAnnouncement(notice.id, { ...content, audience: PROPERTY, propertyId: home.towerB }, STAFF);
      await expect(readers(notice.id)).resolves.toEqual(['cara', 'owen']);
    });

    it('cannot name a property or unit of another organization, or a unit of another property', async () => {
      await expect(write({ audience: PROPERTY, propertyId: elsewhere.towerA })).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        write({ audience: UNITS, propertyId: home.towerA, unitIds: [elsewhere.units.ana] }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        write({ audience: UNITS, propertyId: home.towerA, unitIds: [home.units.cara] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('cannot be read, changed, or removed by staff of another organization', async () => {
      const notice = await write({});
      const outside = servicesFor(elsewhere.id).announcements;
      const body = { title: 'Changed', body: 'Changed', audience: ORGANIZATION };

      expect((await outside.getAnnouncements(PAGE)).data.map(({ id }) => id)).not.toContain(notice.id);
      await expect(outside.updateAnnouncement(notice.id, body, STAFF)).rejects.toBeInstanceOf(NotFoundException);
      await expect(outside.publishAnnouncement(notice.id, STAFF)).rejects.toBeInstanceOf(NotFoundException);
      await expect(outside.removeAnnouncement(notice.id, STAFF)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('lists drafts first, then the latest, and by state and property', async () => {
      const scoped = servicesFor(home.id, limitedTo(home.towerB)).announcements;
      const everywhere = await write({ title: 'Everywhere' });
      const atA = await write({ audience: PROPERTY, propertyId: home.towerA });
      const draftAtB = await write({ audience: PROPERTY, propertyId: home.towerB, publish: false });

      const seen = (await scoped.getAnnouncements(PAGE)).data;
      expect(seen[0]).toMatchObject({ id: draftAtB.id, status: 'DRAFT' });
      expect(seen[1].id).toBe(everywhere.id);
      expect(seen.map(({ id }) => id)).not.toContain(atA.id);

      const active = await scoped.getAnnouncements({ ...PAGE, status: 'ACTIVE' });
      expect(new Set(active.data.map(({ status }) => status))).toEqual(new Set(['ACTIVE']));
      expect(active.meta.total).toBe(active.data.length);
    });

    it('is refused by the database when its audience and property disagree', async () => {
      const mismatched = (data: { audience: AnnouncementAudience; propertyId: string | null }) =>
        runInTenantTransaction(prisma, home.id, (tx) =>
          tx.announcement.create({ data: { organizationId: home.id, title: 'x', body: 'x', ...data } }),
        );

      await expect(mismatched({ audience: PROPERTY, propertyId: null })).rejects.toThrow();
      await expect(mismatched({ audience: ORGANIZATION, propertyId: home.towerA })).rejects.toThrow();
    });

    it('is invisible without a tenant, and to another one, even when asked for by id', async () => {
      const notice = await write({ audience: UNITS, propertyId: home.towerA, unitIds: [home.units.ana] });
      const units = { where: { announcementId: notice.id } };

      await expect(prisma.announcement.findMany({ where: { id: notice.id } })).resolves.toEqual([]);
      await expect(prisma.announcementUnit.findMany(units)).resolves.toEqual([]);
      await expect(
        runInTenantTransaction(prisma, elsewhere.id, (tx) => tx.announcementUnit.findMany(units)),
      ).resolves.toEqual([]);
    });
  });

  describe('comments on a request', () => {
    const staffSide = () => servicesFor(home.id);
    const author = (ctx: PortalAccountContext) => ({ residentId: ctx.residentId, userId: ctx.userId });

    it('carries replies both ways and keeps internal notes with staff', async () => {
      const { comments, requests } = staffSide();
      const { ana } = home.residents;
      const requestId = await home.fileRequest(ana);
      const before = await requests.getResidentMaintenanceRequest(ana.residentId, requestId);
      expect(before).toMatchObject({ comments: [], latestReply: null });

      await comments.addStaffComment(requestId, { body: SECRET, isInternal: true }, home.staffUserId);
      const afterNote = await requests.getResidentMaintenanceRequest(ana.residentId, requestId);
      // An internal note leaves no trace: not the text, not a count, not a changed date.
      expect(afterNote).toEqual(before);

      await comments.addStaffComment(requestId, { body: 'We can come at 2 PM.', isInternal: false }, home.staffUserId);
      const seen = await comments.addResidentComment(author(ana), requestId, { body: 'That works.' });

      expect(seen.comments.map(({ body, byResident }) => [body, byResident])).toEqual([
        ['We can come at 2 PM.', false],
        ['That works.', true],
      ]);
      expect(seen.latestReply).toMatchObject({ byResident: true });
      for (const reply of seen.comments) {
        expect(Object.keys(reply).sort()).toEqual(['body', 'byResident', 'createdAt', 'id']);
      }

      const forStaff = await requests.getMaintenanceRequest(requestId);
      expect(forStaff.comments.map(({ body, isInternal, by }) => [body, isInternal, by?.name])).toEqual([
        [SECRET, true, 'Sam Staff'],
        ['We can come at 2 PM.', false, 'Sam Staff'],
        ['That works.', false, 'Ana Reyes'],
      ]);
    });

    it('never shows an internal note anywhere on the portal, even as the only or latest comment', async () => {
      const { comments, requests } = staffSide();
      const { ana } = home.residents;
      const requestId = await home.fileRequest(ana);
      await comments.addResidentComment(author(ana), requestId, { body: 'Any update?' });
      await comments.addStaffComment(requestId, { body: SECRET, isInternal: true }, home.staffUserId);

      const portalAnswers = [
        await requests.getResidentMaintenanceRequest(ana.residentId, requestId),
        await requests.getResidentMaintenanceRequests(ana.residentId, PAGE),
        await comments.addResidentComment(author(ana), requestId, { body: 'Hello?' }),
        await requests.cancelResidentMaintenanceRequest(ana.residentId, requestId, { ...STAFF, id: ana.userId }),
      ];

      const text = JSON.stringify(portalAnswers);
      expect(text).toContain('Any update?');
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('isInternal');
      expect(text).not.toContain('Sam Staff');
      const row = portalAnswers[1] as Awaited<ReturnType<MaintenanceRequestsService['getResidentMaintenanceRequests']>>;
      expect(row.data.find(({ id }) => id === requestId)?.latestReply).toMatchObject({ byResident: true });
    });

    it("cannot be read or written on another resident's request, or from another organization", async () => {
      const { comments, requests } = staffSide();
      const { ana, ben } = home.residents;
      const requestId = await home.fileRequest(ana);
      const outside = servicesFor(elsewhere.id);
      const body = 'Not mine';

      await expect(requests.getResidentMaintenanceRequest(ben.residentId, requestId)).rejects.toBeInstanceOf(NotFoundException);
      await expect(comments.addResidentComment(author(ben), requestId, { body })).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        outside.comments.addResidentComment(author(elsewhere.residents.ana), requestId, { body }),
      ).rejects.toBeInstanceOf(NotFoundException);
      // Even with the right resident id, another organization's session finds nothing.
      await expect(outside.comments.addResidentComment(author(ana), requestId, { body })).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        outside.comments.addStaffComment(requestId, { body, isInternal: false }, home.staffUserId),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect((await requests.getMaintenanceRequest(requestId)).comments).toEqual([]);
    });

    it('respects the property limits of staff', async () => {
      const requestId = await home.fileRequest(home.residents.ana);
      const { comments } = servicesFor(home.id, limitedTo(home.towerB));

      await expect(
        comments.addStaffComment(requestId, { body: 'Hello', isInternal: false }, home.staffUserId),
      ).rejects.toMatchObject({ status: 403 });
    });

    it('posts a resident reply once when the app sends it twice', async () => {
      const { comments } = staffSide();
      const { ana } = home.residents;
      const requestId = await home.fileRequest(ana);
      const key = randomUUID();

      await comments.addResidentComment(author(ana), requestId, { body: 'Please call first.' }, key);
      const again = await comments.addResidentComment(author(ana), requestId, { body: 'Please call first.' }, key);

      expect(again.comments).toHaveLength(1);
    });

    it('is refused by the database when a resident comment is marked internal', async () => {
      const requestId = await home.fileRequest(home.residents.ana);

      await expect(
        runInTenantTransaction(prisma, home.id, (tx) =>
          tx.maintenanceRequestComment.create({
            data: { organizationId: home.id, requestId, body: 'x', isInternal: true, byResident: true },
          }),
        ),
      ).rejects.toThrow();
    });
  });

  function servicesFor(organizationId: string, scope: PropertyScope = PropertyScope.ALL) {
    const tenant = new TenantPrismaService(
      { session: { session: { activeOrganizationId: organizationId } } } as never,
      prisma,
    );
    const propertyScope = propertyScopeServiceFor(scope);
    const audit = new AuditEventsService(tenant);
    const requests = new MaintenanceRequestsService(prisma, tenant, {} as never, propertyScope, audit);
    return {
      announcements: new AnnouncementsService(prisma, tenant, propertyScope, audit),
      portalAnnouncements: new PortalAnnouncementsService(prisma),
      requests,
      comments: new MaintenanceRequestCommentsService(prisma, tenant, requests),
    };
  }

  /**
   * Tower A: Ana and Ben rent, Owen owns, and a past tenant's lease has ended.
   * Tower B: Cara rents, and Owen rents a second home.
   */
  async function seedOrganization(name: string) {
    const { id } = await prisma.organization.create({ data: { name, slug: `resident-messages-${randomUUID()}` } });
    const staffUser = await createUser('Sam Staff');
    const anaUser = await createUser('Ana Reyes');

    return runInTenantTransaction(prisma, id, async (tx) => {
      const type = await tx.propertyType.create({ data: { organizationId: id, name: 'Building' } });
      const tower = async (towerName: string) => {
        const { id: propertyId } = await tx.property.create({
          data: {
            organizationId: id,
            propertyTypeId: type.id,
            name: towerName,
            addressLine: '1 Test Street',
            city: 'Manila',
            mode: PropertyMode.RENTAL,
          },
        });
        const floor = await tx.floor.create({ data: { organizationId: id, propertyId, level: 1 } });
        return {
          id: propertyId,
          unit: async (unitNo: string) =>
            (await tx.unit.create({ data: { organizationId: id, propertyId, floorId: floor.id, unitNo } })).id,
        };
      };
      const resident = async (firstName: string, userId: string = randomUUID()): Promise<PortalAccountContext> => {
        const { id: residentId } = await tx.resident.create({
          data: { organizationId: id, firstName, lastName: 'Reyes', contactNo: '09170000000' },
        });
        return { userId, residentId, organizationId: id, email: 'resident@example.com', firstName, lastName: 'Reyes' };
      };
      const lease = ({ residentId }: PortalAccountContext, unitId: string, endsInDays = 365) =>
        tx.lease.create({
          data: {
            organizationId: id,
            unitId,
            residentId,
            startDate: inDays(-400),
            endDate: inDays(endsInDays),
            monthlyRent: 12500,
            dueDay: 5,
          },
        });

      const towerA = await tower('Tower A');
      const towerB = await tower('Tower B');
      const units = {
        ana: await towerA.unit('1A'),
        ben: await towerA.unit('1B'),
        owen: await towerA.unit('1C'),
        past: await towerA.unit('1D'),
        cara: await towerB.unit('2A'),
        owenRents: await towerB.unit('2B'),
      };
      const residents = {
        ana: await resident('Ana', anaUser),
        ben: await resident('Ben'),
        cara: await resident('Cara'),
        owen: await resident('Owen'),
        past: await resident('Past'),
      };
      await lease(residents.ana, units.ana);
      await lease(residents.ben, units.ben);
      await lease(residents.cara, units.cara);
      await lease(residents.owen, units.owenRents);
      await lease(residents.past, units.past, -30);
      await tx.unitOwnership.create({
        data: { organizationId: id, unitId: units.owen, residentId: residents.owen.residentId, startDate: inDays(-400) },
      });

      /** Files a request at Ana's unit, as Residence Care would. */
      const fileRequest = async (ctx: PortalAccountContext) =>
        (await servicesFor(id).requests.createResidentMaintenanceRequest(ctx.residentId, { title: 'Leak', notes: 'Sink' }, [])).id;

      return { id, towerA: towerA.id, towerB: towerB.id, units, residents, staffUserId: staffUser, fileRequest };
    });
  }

  async function createUser(name: string): Promise<string> {
    const { id } = await prisma.user.create({
      data: { id: randomUUID(), name, email: `${randomUUID()}@example.com` },
    });
    return id;
  }
});
