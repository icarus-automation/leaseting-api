import { randomUUID } from 'node:crypto';

import { BillType, PropertyMode } from '@prisma/client';

import { closeSearchWord, isCloseTo } from '../../src/common/utils/close-match.util';
import { PropertyScope } from '../../src/core/auth/property-scope';
import { limitedTo, propertyScopeServiceFor } from '../../src/core/auth/property-scope.fixture';
import { findCloseResidents } from '../../src/core/database/close-names';
import { PrismaService } from '../../src/core/database/prisma.service';
import { type TenantClient, withTenantContext } from '../../src/core/database/tenant-context';
import type { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import type { R2StorageService } from '../../src/core/storage/r2-storage.service';
import { BillsService } from '../../src/modules/bills/bills.service';
import { KitResidentsService } from '../../src/modules/kit/residents/kit-residents.service';
import { LeasesService } from '../../src/modules/leases/leases.service';
import { MembersService } from '../../src/modules/members/members.service';
import { ResidentsService } from '../../src/modules/residents/residents.service';

jest.mock('../../src/core/auth/organization-auth.service', () => ({ OrganizationAuthService: class {} }));

const DAY_MS = 24 * 60 * 60 * 1000;
const fromToday = (days: number) => new Date(Date.now() + days * DAY_MS);
const PAGE = { page: 1, limit: 10 };

interface Organization {
  id: string;
  db: TenantClient;
  propertyIds: string[];
}

interface TenantSeed {
  first: string;
  last: string;
  email?: string;
  unitNo?: string;
  /** Index of the property the unit is at. */
  at?: number;
  archived?: boolean;
  bill?: { chargeName?: string; notes?: string; type?: BillType };
}

/**
 * The staff searches against a real Postgres, as the app's own role under row level
 * security: what each finds from a misspelled word, in what order, and for whom.
 */
describe('Typo-tolerant search (Postgres)', () => {
  const prisma = new PrismaService();
  let ours: Organization;
  let theirs: Organization;

  async function createOrganization(name: string): Promise<Organization> {
    const { id } = await prisma.organization.create({ data: { name, slug: `typo-search-${randomUUID()}` } });
    const db = withTenantContext(prisma, id);
    const type = await db.propertyType.create({ data: { organizationId: id, name: 'Apartment' } });
    const propertyIds: string[] = [];
    for (const propertyName of ['Brickstone', 'Lakeview']) {
      const property = await db.property.create({
        data: {
          organizationId: id,
          propertyTypeId: type.id,
          name: propertyName,
          addressLine: '1 Test Street',
          city: 'Manila',
          mode: PropertyMode.RENTAL,
        },
      });
      propertyIds.push(property.id);
    }
    return { id, db, propertyIds };
  }

  async function addTenant({ id: organizationId, db, propertyIds }: Organization, seed: TenantSeed): Promise<void> {
    const resident = await db.resident.create({
      data: {
        organizationId,
        firstName: seed.first,
        lastName: seed.last,
        email: seed.email,
        contactNo: '09170000000',
        isArchived: seed.archived ?? false,
      },
    });
    if (!seed.unitNo) return;

    const propertyId = propertyIds[seed.at ?? 0];
    const floor =
      (await db.floor.findFirst({ where: { propertyId } })) ??
      (await db.floor.create({ data: { organizationId, propertyId, level: 1 } }));
    const unit = await db.unit.create({
      data: { organizationId, propertyId, floorId: floor.id, unitNo: seed.unitNo },
    });
    const lease = await db.lease.create({
      data: {
        organizationId,
        unitId: unit.id,
        residentId: resident.id,
        startDate: fromToday(-100),
        endDate: fromToday(200),
        monthlyRent: 18000,
        dueDay: 5,
      },
    });
    if (!seed.bill) return;
    await db.bill.create({
      data: {
        organizationId,
        residentId: resident.id,
        leaseId: lease.id,
        type: seed.bill.type ?? BillType.OTHER,
        chargeName: seed.bill.chargeName,
        notes: seed.bill.notes,
        amount: 500,
        dueDate: fromToday(10),
      },
    });
  }

  async function addMember({ id: organizationId }: Organization, name: string, email: string): Promise<void> {
    const user = await prisma.user.create({ data: { name, email } });
    await prisma.member.create({ data: { organizationId, userId: user.id, role: 'admin' } });
  }

  beforeAll(async () => {
    ours = await createOrganization('Ours');
    theirs = await createOrganization('Theirs');

    const tenants: TenantSeed[] = [
      { first: 'Maria', last: 'Pasiliao', unitNo: '101', bill: { chargeName: 'Late fee' } },
      { first: 'Juan', last: 'De La Cruz', email: 'juan@example.com', unitNo: '102', bill: { type: BillType.WATER } },
      { first: 'Cristina', last: 'Lopez', unitNo: '103', bill: { notes: 'Paid at the desk' } },
      { first: 'Christina', last: 'Uy', unitNo: '201', at: 1, bill: { chargeName: 'Aircon cleaning' } },
      { first: 'Renz', last: 'Lim', unitNo: '202', at: 1, bill: { type: BillType.ELECTRICITY } },
      { first: 'Rosa', last: 'Muñoz', email: 'rosa.pasilao@example.com' },
      { first: 'Maria', last: 'Pasilio', archived: true },
    ];
    for (const tenant of tenants) await addTenant(ours, tenant);
    await addTenant(theirs, { first: 'Theirs', last: 'Pasiliao', unitNo: '101', bill: { chargeName: 'Late fee' } });

    const suffix = randomUUID();
    await addMember(ours, 'Andrea Villanueva', `andrea-${suffix}@example.com`);
    await addMember(ours, 'Andre Bautista', `andre-${suffix}@example.com`);
    await addMember(theirs, 'Andrea Villanueva', `andrea-theirs-${suffix}@example.com`);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  function servicesFor({ id, db }: Organization, scope: PropertyScope = PropertyScope.ALL) {
    const tenant = { client: db, organizationId: id } as unknown as TenantPrismaService;
    const storage = { publicUrl: () => null } as unknown as R2StorageService;
    const propertyScope = propertyScopeServiceFor(scope);
    return {
      residents: new ResidentsService(tenant, storage, propertyScope, prisma, {} as never),
      leases: new LeasesService(tenant, prisma, propertyScope, {} as never),
      bills: new BillsService(tenant, storage, propertyScope, prisma, {} as never),
      members: new MembersService(prisma, tenant, propertyScope, {} as never, {} as never),
      kit: new KitResidentsService(tenant, propertyScope),
    };
  }

  const fullName = (person: { firstName: string; lastName: string }) => `${person.firstName} ${person.lastName}`;

  async function tenantsFound(q: string, filters: object = {}, scope?: PropertyScope): Promise<string[]> {
    const { data, meta } = await servicesFor(ours, scope).residents.getAllResidents({ ...PAGE, q, ...filters });
    expect(meta.total).toBe(data.length);
    return data.map(fullName);
  }

  describe('Tenants', () => {
    it.each([
      ['a missing letter', 'Lopz', 'Cristina Lopez'],
      ['two letters swapped', 'Lpoez', 'Cristina Lopez'],
      ['a name typed without its spaces', 'delacruz', 'Juan De La Cruz'],
      ['a typo in a name typed without its spaces', 'delacrux', 'Juan De La Cruz'],
      ['a swap in a short name', 'Curz', 'Juan De La Cruz'],
      ['a missing accent', 'munoz', 'Rosa Muñoz'],
      ['a typo in one of several words', 'maria pasilao', 'Maria Pasiliao'],
      ['a typo in every word, in any order', 'curz jaun', 'Juan De La Cruz'],
    ])('finds a tenant from %s', async (_, q, name) => {
      expect(await tenantsFound(q)).toEqual([name]);
    });

    it('lists tenants that match as typed first, then the close ones', async () => {
      expect(await tenantsFound('cristina')).toEqual(['Cristina Lopez', 'Christina Uy']);
      expect(await tenantsFound('christina')).toEqual(['Christina Uy', 'Cristina Lopez']);
      // Matched by email as typed, ahead of the name that is one letter off.
      expect(await tenantsFound('pasilao')).toEqual(['Rosa Muñoz', 'Maria Pasiliao']);
    });

    it('pages across exact and close matches without repeating or losing one', async () => {
      const { residents } = servicesFor(ours);
      const pages = await Promise.all(
        [1, 2, 3].map((page) => residents.getAllResidents({ page, limit: 1, q: 'cristina' })),
      );

      expect(pages.map(({ data }) => data.map(fullName))).toEqual([['Cristina Lopez'], ['Christina Uy'], []]);
      expect(pages.map(({ meta }) => [meta.total, meta.lastPage])).toEqual([[2, 2], [2, 2], [2, 2]]);
    });

    it('needs every word to match', async () => {
      expect(await tenantsFound('pasiilao lopez')).toEqual([]);
    });

    it.each(['lin', 'uu', '999', 'xyz', 'rent'])('adds nothing for %s', async (q) => {
      expect(await tenantsFound(q)).toEqual(q === 'rent' ? ['Renz Lim'] : []);
    });

    it('keeps the other filters on close matches', async () => {
      expect(await tenantsFound('delacruz', { scope: 'archived' })).toEqual([]);
      expect(await tenantsFound('pasillio', { scope: 'archived' })).toEqual(['Maria Pasilio']);
      expect(await tenantsFound('cristina', { propertyId: ours.propertyIds[1] })).toEqual(['Christina Uy']);
    });

    it("stays within the viewer's properties", async () => {
      expect(await tenantsFound('cristina', {}, limitedTo(ours.propertyIds[0]))).toEqual(['Cristina Lopez']);
    });
  });

  it('finds leases by a misspelled tenant, alone or with the unit number', async () => {
    const { leases } = servicesFor(ours);
    const unitsFor = async (q: string) =>
      (await leases.getAllLeases({ ...PAGE, q })).data.map((lease) => lease.unit.unitNo);

    expect(await unitsFor('pasilao')).toEqual(['101']);
    expect(await unitsFor('delacruz 102')).toEqual(['102']);
    expect(await unitsFor('delacruz 101')).toEqual([]);
    expect(await unitsFor('cristina')).toEqual(['103', '201']);
  });

  describe('Bills', () => {
    const billsFor = async (q: string, filters: object = {}) => {
      const { data, meta } = await servicesFor(ours).bills.getAllBills({ ...PAGE, q, ...filters });
      expect(meta.total).toBe(data.length);
      return data.map((bill) => `${bill.lease?.resident.lastName}: ${bill.label}`);
    };

    it('finds bills by a misspelled tenant, including bills with no charge name or notes', async () => {
      expect(await billsFor('pasilao')).toEqual(['Pasiliao: Late fee']);
      expect(await billsFor('delacruz')).toEqual(['De La Cruz: Water']);
      expect(await billsFor('delacruz water')).toEqual(['De La Cruz: Water']);
      expect(await billsFor('delacruz', { type: BillType.ELECTRICITY })).toEqual([]);
    });

    it('lists bills that match as typed first', async () => {
      expect(await billsFor('cristina')).toEqual(['Lopez: Other Charges', 'Uy: Aircon cleaning']);
    });

    it('finds bills by a misspelled label when no tenant has that name', async () => {
      expect(await billsFor('electrcity')).toEqual(['Lim: Electricity']);
      expect(await billsFor('aircon claening')).toEqual(['Uy: Aircon cleaning']);
    });

    it('does not read a bill label as a misspelled name, or a name as a label', async () => {
      expect(await billsFor('rent')).toEqual([]);
      expect(await billsFor('renz')).toEqual(['Lim: Electricity']);
    });
  });

  it('finds users by a misspelled name or email, exact matches first, in this organization only', async () => {
    const { members } = servicesFor(ours);
    const namesFor = async (q: string) => (await members.getAllMembers({ ...PAGE, q })).data.map(({ name }) => name);

    expect(await namesFor('vilanueva')).toEqual(['Andrea Villanueva']);
    // Both are close matches, and which sorts first depends on the database's collation.
    expect((await namesFor('andrae')).sort()).toEqual(['Andre Bautista', 'Andrea Villanueva']);
    expect(await namesFor('Andrea')).toEqual(['Andrea Villanueva', 'Andre Bautista']);
    expect(await namesFor('villanueva andrea')).toEqual(['Andrea Villanueva']);
    expect(await namesFor('baustista andre')).toEqual(['Andre Bautista']);
  });

  it('offers a misspelled tenant in the Kit mention picker, after those that match as typed', async () => {
    const { kit } = servicesFor(ours);
    const namesFor = async (search: string) =>
      (await kit.searchMentionableResidents(search)).map(({ name }) => name);

    expect(await namesFor('pasilao')).toEqual(['Maria Pasiliao']);
    expect(await namesFor('delacruz')).toEqual(['Juan De La Cruz']);
    expect(await namesFor('cristina')).toEqual(['Cristina Lopez', 'Christina Uy']);
  });

  it("never finds another organization's tenants, leases, bills or users", async () => {
    const outsider = servicesFor(theirs);

    const tenants = await outsider.residents.getAllResidents({ ...PAGE, q: 'pasilao' });
    expect(tenants.data.map(fullName)).toEqual(['Theirs Pasiliao']);
    expect(tenants.meta.total).toBe(1);
    expect((await outsider.leases.getAllLeases({ ...PAGE, q: 'delacruz' })).meta.total).toBe(0);
    expect((await outsider.bills.getAllBills({ ...PAGE, q: 'delacruz' })).meta.total).toBe(0);
    expect((await outsider.members.getAllMembers({ ...PAGE, q: 'baustista' })).meta.total).toBe(0);
    expect((await outsider.members.getAllMembers({ ...PAGE, q: 'vilanueva' })).meta.total).toBe(1);
  });

  it("reads close names through row level security, not only the query's own filter", async () => {
    // Asks for our rows on a connection whose organization is theirs.
    const [, rows] = await prisma.$transaction([
      prisma.$executeRaw`SELECT set_config('app.current_org_id', ${theirs.id}, true)`,
      prisma.$queryRaw<unknown[]>`
        SELECT "id" FROM "residents"
        WHERE "organization_id" = ${ours.id} AND word_similarity('pasilao', "last_name") > 0.3`,
    ]);

    expect(rows).toEqual([]);
  });

  it('gives the matching rules every name they would accept', async () => {
    const names = ['Reyes', 'Santos', 'Mendoza', 'Villanueva', 'Uytengsu', 'Ocampo', 'Dizon', 'Ferrer'];
    const { id: organizationId, db } = await createOrganization('Recall');
    await db.resident.createMany({
      data: names.map((lastName) => ({ organizationId, firstName: 'Kim', lastName, contactNo: '0917' })),
    });

    const missed: string[] = [];
    for (const name of names) {
      const typos = singleTypos(name.toLowerCase()).filter((typo) => {
        const word = closeSearchWord(typo);
        return word !== null && !name.toLowerCase().includes(typo) && isCloseTo(word, name);
      });
      const found = await findCloseResidents({ client: db, organizationId }, typos);
      missed.push(...typos.filter((typo) => !found.has(typo)).map((typo) => `${typo} (${name})`));
    }

    expect(missed).toEqual([]);
  });
});

/** Every word one letter dropped, doubled, changed or swapped away from `word`. */
function singleTypos(word: string): string[] {
  const letters = [...word];
  return [
    ...new Set(
      letters.flatMap((letter, index) => [
        word.slice(0, index) + word.slice(index + 1),
        word.slice(0, index) + letter + word.slice(index),
        word.slice(0, index) + 'x' + word.slice(index + 1),
        word.slice(0, index) + (letters[index + 1] ?? '') + letter + word.slice(index + 2),
      ]),
    ),
  ].filter((typo) => typo !== word);
}
