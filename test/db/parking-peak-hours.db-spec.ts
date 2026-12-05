import { randomUUID } from 'node:crypto';

import { ParkingSessionStatus, Prisma, PropertyMode } from '@prisma/client';

import { PropertyScope } from '../../src/core/auth/property-scope';
import { PropertyScopeService } from '../../src/core/auth/property-scope.service';
import { PrismaService } from '../../src/core/database/prisma.service';
import { withTenantContext } from '../../src/core/database/tenant-context';
import { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import { AuditEventsService } from '../../src/modules/audit-events/audit-events.service';
import { ParkingOverviewService } from '../../src/modules/parking-overview/parking-overview.service';
import { ParkingPeakHours } from '../../src/modules/parking-overview/parking-peak-hours.util';

/** The UTC instant whose Manila clock reads `day` at `hour`:`minute`. */
function manila(day: string, hour: number, minute = 0): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date, hour - 8, minute));
}

/** Only the hours that saw a stay, as `hour: arrivals/exits`. */
function busyHours(result: ParkingPeakHours): string[] {
  return result.hours
    .filter((slot) => slot.arrivals > 0 || slot.exits > 0)
    .map((slot) => `${slot.hour}: ${slot.arrivals}/${slot.exits}`);
}

const WINDOW = { from: '2026-11-02', to: '2026-11-03' };

/**
 * Peak hours against a real Postgres, as the app's own role under row-level
 * security. The aggregate is raw SQL, so only a database can show that the
 * hour lands on the Manila clock and the filters reach the right rows.
 */
describe('parking peak hours (Postgres)', () => {
  const prisma = new PrismaService();
  const ids = { propertyA: '', propertyB: '', terminalA: '', terminalB: '' };
  let organizationId: string;
  let scope: PropertyScope = PropertyScope.ALL;
  let overview: ParkingOverviewService;

  beforeAll(async () => {
    organizationId = (
      await prisma.organization.create({ data: { name: 'Peak hours', slug: `peak-hours-${randomUUID()}` } })
    ).id;
    const other = await prisma.organization.create({
      data: { name: 'Peak hours elsewhere', slug: `peak-hours-other-${randomUUID()}` },
    });
    const attendant = await prisma.user.create({
      data: { name: 'Gate Attendant', email: `peak-hours-${randomUUID()}@example.test` },
    });

    const floor = await seedFloor(organizationId, attendant.id, ['Peak Tower', 'Peak Annex']);
    Object.assign(ids, {
      propertyA: floor.properties[0],
      propertyB: floor.properties[1],
      terminalA: floor.terminals[0],
      terminalB: floor.terminals[1],
    });
    const db = withTenantContext(prisma, organizationId);
    const pass = await db.parkingPass.create({
      data: {
        organizationId,
        propertyId: ids.propertyA,
        vehicleTypeId: floor.vehicleType,
        plateDisplay: 'PSS 100',
        plateKey: 'PSS100',
        holderName: 'Pass Holder',
        paidUntil: new Date(Date.UTC(2026, 11, 31)),
      },
    });

    const stay = floor.stay;
    await db.parkingSession.createMany({
      data: [
        stay('A', manila('2026-11-02', 8, 15), manila('2026-11-02', 10, 40)),
        // 23:30 and 00:20 Manila are 15:30 and 16:20 UTC: one UTC day, two Manila days.
        stay('A', manila('2026-11-02', 23, 30), manila('2026-11-03', 0, 20)),
        { ...stay('A', manila('2026-11-02', 8, 45), null), status: ParkingSessionStatus.VOID, voidedAt: manila('2026-11-02', 9), voidedReason: 'Test ticket' },
        { ...stay('A', manila('2026-11-03', 9, 5), null), status: ParkingSessionStatus.OPEN },
        { ...stay('A', manila('2026-11-03', 7, 10), manila('2026-11-03', 18, 0)), passId: pass.id, feeAmount: new Prisma.Decimal(0) },
        // Arrived before the window: only its exit counts.
        stay('A', manila('2026-10-31', 22, 0), manila('2026-11-02', 6, 30)),
        // Leaves after the window: only its arrival counts.
        stay('A', manila('2026-11-03', 20, 0), manila('2026-11-04', 9, 0)),
        stay('B', manila('2026-11-02', 8, 5), manila('2026-11-02', 12, 0)),
      ],
    });

    const elsewhere = await seedFloor(other.id, attendant.id, ['Other Tower']);
    await withTenantContext(prisma, other.id).parkingSession.createMany({
      data: [elsewhere.stay('A', manila('2026-11-02', 8, 0), manila('2026-11-02', 10, 0))],
    });

    const tenant = new TenantPrismaService(
      { session: { session: { activeOrganizationId: organizationId } } } as never,
      prisma,
    );
    const propertyScope = { assertParkingFilter: () => Promise.resolve(scope) } as unknown as PropertyScopeService;
    overview = new ParkingOverviewService(prisma, tenant, propertyScope, {} as AuditEventsService);
  });

  afterEach(() => {
    scope = PropertyScope.ALL;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('counts arrivals by entry hour and exits by exit hour on the Manila clock', async () => {
    const result = await overview.getPeakHours(WINDOW);

    expect(result.from).toBe(WINDOW.from);
    expect(result.to).toBe(WINDOW.to);
    expect(result.hours.map((slot) => slot.hour)).toEqual(Array.from({ length: 24 }, (_, hour) => hour));
    // The void at 08:45 is gone, the open stay only arrives, and the pass stay counts both ways.
    expect(busyHours(result)).toEqual([
      '0: 0/1',
      '6: 0/1',
      '7: 1/0',
      '8: 2/0',
      '9: 1/0',
      '10: 0/1',
      '12: 0/1',
      '18: 0/1',
      '20: 1/0',
      '23: 1/0',
    ]);
    expect({ arrivals: result.arrivals, exits: result.exits }).toEqual({ arrivals: 6, exits: 5 });
  });

  it('narrows to one terminal or one property', async () => {
    const terminal = await overview.getPeakHours({ ...WINDOW, terminalId: ids.terminalB });
    expect(busyHours(terminal)).toEqual(['8: 1/0', '12: 0/1']);

    const property = await overview.getPeakHours({ ...WINDOW, propertyId: ids.propertyA });
    expect({ arrivals: property.arrivals, exits: property.exits }).toEqual({ arrivals: 5, exits: 4 });
  });

  it("keeps a caller with property limits to their own properties' stays", async () => {
    scope = PropertyScope.forMember('member', [ids.propertyB]);
    expect(busyHours(await overview.getPeakHours(WINDOW))).toEqual(['8: 1/0', '12: 0/1']);
  });

  it('answers every hour at zero for a range with no stays', async () => {
    const quiet = await overview.getPeakHours({ from: '2026-10-01', to: '2026-10-02' });

    expect(quiet.hours).toHaveLength(24);
    expect({ arrivals: quiet.arrivals, exits: quiet.exits }).toEqual({ arrivals: 0, exits: 0 });
  });

  /** Properties with one terminal each, an open shift on each, and a car type, in one organization. */
  async function seedFloor(orgId: string, attendantId: string, names: string[]) {
    const db = withTenantContext(prisma, orgId);
    const type = await db.propertyType.create({ data: { organizationId: orgId, name: 'Mixed use' } });
    const vehicleType = await db.vehicleType.create({ data: { organizationId: orgId, name: 'Car' } });
    const properties: string[] = [];
    const terminals: string[] = [];
    const shifts: string[] = [];
    for (const name of names) {
      const property = await db.property.create({
        data: { organizationId: orgId, propertyTypeId: type.id, name, addressLine: '1 Test Street', city: 'Manila', mode: PropertyMode.RENTAL },
      });
      const terminal = await db.parkingTerminal.create({
        data: { organizationId: orgId, propertyId: property.id, name: `${name} Gate` },
      });
      const shift = await db.parkingShift.create({
        data: { organizationId: orgId, terminalId: terminal.id, attendantId },
      });
      properties.push(property.id);
      terminals.push(terminal.id);
      shifts.push(shift.id);
    }

    let ticket = 0;
    /** A paid stay at the first (`A`) or second (`B`) terminal, or still parked when `exitAt` is null. */
    const stay = (at: 'A' | 'B', entryAt: Date, exitAt: Date | null): Prisma.ParkingSessionCreateManyInput => {
      const index = at === 'A' ? 0 : 1;
      ticket += 1;
      return {
        organizationId: orgId,
        ticketCode: `PK-${ticket}-${randomUUID().slice(0, 8)}`,
        plateNumber: `ABC ${ticket}`,
        status: exitAt ? ParkingSessionStatus.PAID : ParkingSessionStatus.OPEN,
        entryAt,
        exitAt,
        feeAmount: exitAt ? new Prisma.Decimal(50) : null,
        terminalId: terminals[index],
        vehicleTypeId: vehicleType.id,
        entryShiftId: shifts[index],
        entryAttendantId: attendantId,
        exitShiftId: exitAt ? shifts[index] : null,
        exitAttendantId: exitAt ? attendantId : null,
      };
    };
    return { properties, terminals, vehicleType: vehicleType.id, stay };
  }
});
