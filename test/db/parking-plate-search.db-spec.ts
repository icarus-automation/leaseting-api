import { randomUUID } from 'node:crypto';

import { ParkingSessionStatus, PropertyMode } from '@prisma/client';

import { PropertyScope } from '../../src/core/auth/property-scope';
import { limitedTo, propertyScopeServiceFor } from '../../src/core/auth/property-scope.fixture';
import { PrismaService } from '../../src/core/database/prisma.service';
import { withTenantContext } from '../../src/core/database/tenant-context';
import type { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import { ParkingSessionsService } from '../../src/modules/parking-operations/parking-sessions.service';

interface Gate {
  propertyId: string;
  terminalId: string;
}

interface Organization {
  id: string;
  tower: Gate;
  annex: Gate;
  park(plateNumber: string, at?: Gate, status?: ParkingSessionStatus): Promise<void>;
}

/**
 * The plate search on Vehicle out against a real Postgres, as the app's own role under
 * row level security: which stays a plate finds, in what order, and for whom.
 */
describe('Parking plate search (Postgres)', () => {
  const prisma = new PrismaService();
  let ours: Organization;
  let theirs: Organization;

  async function createOrganization(name: string, attendantId: string): Promise<Organization> {
    const { id: organizationId } = await prisma.organization.create({
      data: { name, slug: `plate-search-${randomUUID()}` },
    });
    const db = withTenantContext(prisma, organizationId);
    const propertyType = await db.propertyType.create({ data: { organizationId, name: 'Mixed use' } });
    const vehicleType = await db.vehicleType.create({ data: { organizationId, name: 'Car' } });
    const shifts = new Map<Gate, string>();

    const openGate = async (gateName: string): Promise<Gate> => {
      const property = await db.property.create({
        data: {
          organizationId,
          propertyTypeId: propertyType.id,
          name: gateName,
          addressLine: '1 Test Street',
          city: 'Manila',
          mode: PropertyMode.RENTAL,
        },
      });
      const terminal = await db.parkingTerminal.create({
        data: { organizationId, propertyId: property.id, name: `${gateName} Gate` },
      });
      const shift = await db.parkingShift.create({ data: { organizationId, terminalId: terminal.id, attendantId } });
      const gate = { propertyId: property.id, terminalId: terminal.id };
      shifts.set(gate, shift.id);
      return gate;
    };

    const tower = await openGate('Tower');
    const annex = await openGate('Annex');
    let minute = 0;
    return {
      id: organizationId,
      tower,
      annex,
      /** Parks one vehicle, a minute after the one before it. */
      park: async (plateNumber, at = tower, status = ParkingSessionStatus.OPEN) => {
        minute += 1;
        await db.parkingSession.create({
          data: {
            organizationId,
            ticketCode: randomUUID().slice(0, 8),
            plateNumber,
            status,
            entryAt: new Date(Date.UTC(2026, 11, 1, 0, minute)),
            terminalId: at.terminalId,
            vehicleTypeId: vehicleType.id,
            entryShiftId: shifts.get(at)!,
            entryAttendantId: attendantId,
          },
        });
      },
    };
  }

  beforeAll(async () => {
    const attendant = await prisma.user.create({
      data: { name: 'Gate Attendant', email: `plate-search-${randomUUID()}@example.test` },
    });
    ours = await createOrganization('Ours', attendant.id);
    theirs = await createOrganization('Theirs', attendant.id);

    await ours.park('ABC 12345');
    await ours.park('ABC 1234');
    await ours.park('NBC-8891', ours.annex);
    await ours.park('XYZ 7770', ours.annex);
    await ours.park('XYZ 7771');
    await ours.park('PAD 5521', ours.tower, ParkingSessionStatus.PAID);
    await theirs.park('QRS 4410');
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function platesFound(
    plate: string,
    { by = ours, scope = PropertyScope.ALL, ...filters }: {
      by?: Organization;
      scope?: PropertyScope;
      terminalId?: string;
      status?: ParkingSessionStatus;
    } = {},
  ): Promise<string[]> {
    const tenant = { client: withTenantContext(prisma, by.id), organizationId: by.id } as unknown as TenantPrismaService;
    const service = new ParkingSessionsService(
      prisma,
      tenant,
      {} as never,
      {} as never,
      propertyScopeServiceFor(scope),
      {} as never,
      {} as never,
    );
    return (await service.getSessions({ plate, ...filters })).map((stay) => stay.plateNumber);
  }

  it.each(['ABC1234', 'ABC-1234', 'ABC 1234', 'abc 1234', ' a b c-1234 '])(
    'finds ABC 1234 from "%s", ahead of a plate that contains it',
    async (typed) => {
      expect(await platesFound(typed)).toEqual(['ABC 1234', 'ABC 12345']);
    },
  );

  it('finds a plate stored with a hyphen, and one from the part a driver remembers', async () => {
    expect(await platesFound('NBC 8891')).toEqual(['NBC-8891']);
    expect(await platesFound('8891')).toEqual(['NBC-8891']);
    expect(await platesFound('c1234')).toEqual(['ABC 12345', 'ABC 1234']);
  });

  it.each([
    ['a wrong letter', 'ABD1234'],
    ['a wrong first letter', 'XBC-1234'],
    ['a missing letter', 'AC 1234'],
    ['an extra letter', 'ABBC1234'],
    ['two characters swapped', 'ACB1234'],
  ])('finds ABC 1234 from %s, whole plates first', async (_, typed) => {
    expect(await platesFound(typed)).toEqual(['ABC 1234', 'ABC 12345']);
  });

  it('shows no close plates when one matches as typed', async () => {
    expect(await platesFound('XYZ7771')).toEqual(['XYZ 7771']);
  });

  it.each(['ABD1235', 'ABD 9234', '1243', 'AB_1%34'])('finds nothing for %s', async (typed) => {
    expect(await platesFound(typed)).toEqual([]);
  });

  it('keeps the terminal and status filters on exact and close matches', async () => {
    expect(await platesFound('ABC1234', { terminalId: ours.annex.terminalId })).toEqual([]);
    expect(await platesFound('ABD1234', { terminalId: ours.annex.terminalId })).toEqual([]);
    expect(await platesFound('PAD5521')).toEqual([]);
    expect(await platesFound('PAD5512')).toEqual([]);
    expect(await platesFound('PAD5512', { status: ParkingSessionStatus.PAID })).toEqual(['PAD 5521']);
  });

  it("stays within the attendant's properties", async () => {
    const towerOnly = limitedTo(ours.tower.propertyId);

    expect(await platesFound('NBC8891', { scope: towerOnly })).toEqual([]);
    expect(await platesFound('NBD8891', { scope: towerOnly })).toEqual([]);
    // The exact plate is at the other property: it is not shown, and does not hide the close one.
    expect(await platesFound('XYZ7770', { scope: towerOnly })).toEqual(['XYZ 7771']);
  });

  it("never finds another organization's vehicles", async () => {
    expect(await platesFound('QRS4410')).toEqual([]);
    expect(await platesFound('QRZ4410')).toEqual([]);
    expect(await platesFound('ABC1234', { by: theirs })).toEqual([]);
    expect(await platesFound('ABD1234', { by: theirs })).toEqual([]);
    expect(await platesFound('QRZ4410', { by: theirs })).toEqual(['QRS 4410']);
  });

  it("reads plates through row level security, not only the query's own filter", async () => {
    // Asks for our rows on a connection whose organization is theirs.
    const [, rows] = await prisma.$transaction([
      prisma.$executeRaw`SELECT set_config('app.current_org_id', ${theirs.id}, true)`,
      prisma.$queryRaw<unknown[]>`SELECT "id" FROM "parking_sessions" WHERE "organization_id" = ${ours.id}`,
    ]);

    expect(rows).toEqual([]);
  });
});
