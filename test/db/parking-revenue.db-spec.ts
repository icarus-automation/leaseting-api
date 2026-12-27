import { randomUUID } from 'node:crypto';

import { ParkingSessionStatus, PaymentDestinationType, PaymentMethod, Prisma, PropertyMode } from '@prisma/client';

import { PropertyScope } from '../../src/core/auth/property-scope';
import { PropertyScopeService } from '../../src/core/auth/property-scope.service';
import { PrismaService } from '../../src/core/database/prisma.service';
import { withTenantContext } from '../../src/core/database/tenant-context';
import { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import { AuditEventsService } from '../../src/modules/audit-events/audit-events.service';
import { ParkingRevenueGranularity } from '../../src/modules/parking-overview/dto/filter-parking-revenue-trends.dto';
import { ParkingOverviewService } from '../../src/modules/parking-overview/parking-overview.service';
import { ParkingPassReportsService } from '../../src/modules/reports/parking-pass-reports.service';
import { ParkingReportsService } from '../../src/modules/reports/parking-reports.service';
import { ParkingRevenueGroupRow } from '../../src/modules/reports/parking-reports.util';

/** The UTC instant whose Manila clock reads `day` at `hour`:`minute`. */
function manila(day: string, hour: number, minute = 0): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date, hour - 8, minute));
}

const WINDOW = { from: '2026-11-02', to: '2026-11-03' };

/** A breakdown as `label: exits, collected`. */
const lines = (rows: ParkingRevenueGroupRow[]) => rows.map((row) => `${row.label}: ${row.exits}, ${row.collected}`);

/**
 * The parking revenue report and the revenue chart against a real Postgres, as the app's
 * own role under row-level security. Both add up in raw SQL, so only a database can show
 * that a fee lands on its Manila day and that the filters reach the right rows.
 */
describe('parking revenue (Postgres)', () => {
  const prisma = new PrismaService();
  let scope: PropertyScope = PropertyScope.ALL;
  let overview: ParkingOverviewService;
  let reports: ParkingReportsService;
  let floor: Awaited<ReturnType<typeof seedFloor>>;

  const dailyRevenue = async (query: { terminalId?: string; propertyId?: string } = {}) => {
    const trends = await overview.getRevenueTrends({ ...WINDOW, ...query, granularity: ParkingRevenueGranularity.DAILY });
    return trends.points.map((point) => `${point.bucket}: ${point.sessionRevenue} + ${point.passRevenue}`);
  };

  beforeAll(async () => {
    const ana = await prisma.user.create({
      data: { name: 'Ana Attendant', email: `parking-revenue-${randomUUID()}@example.test` },
    });
    const ben = await prisma.user.create({
      data: { name: 'Ben Attendant', email: `parking-revenue-${randomUUID()}@example.test` },
    });
    floor = await seedFloor('Parking revenue', ana.id);
    const { organizationId, stay, db } = floor;

    const wallet = await db.paymentDestination.create({
      data: { organizationId, type: PaymentDestinationType.E_WALLET, displayName: 'Gate wallet', providerName: 'GCash', qrImageKey: 'qr.png', accountName: 'Gate', accountNumber: '09170000000' },
    });
    const paidOnline = {
      paymentMethod: PaymentMethod.ONLINE,
      paymentDestinationId: wallet.id,
      paymentDestinationName: wallet.displayName,
      paymentReferenceLast4: '1234',
    };
    await db.parkingSession.createMany({
      data: [
        stay(0, manila('2026-11-02', 10), { feeAmount: 50, billedMinutes: 60 }),
        // 16:20 UTC on Nov 2 is 00:20 Manila on Nov 3.
        stay(0, manila('2026-11-03', 0, 20), { feeAmount: 70.25, billedMinutes: 30, exitAttendantId: ben.id }),
        stay(0, manila('2026-11-03', 9), { feeAmount: 100, ratePlanOverridden: true, ...paidOnline }),
        stay(0, manila('2026-11-03', 10), { feeAmount: 0, ratePlanName: null, passId: floor.passes[0] }),
        stay(1, manila('2026-11-02', 12), { feeAmount: 40, ratePlanName: null, exitShiftId: null, exitAttendantId: null }),
        // Not revenue in this window.
        stay(0, manila('2026-11-02', 11), { feeAmount: 999, status: ParkingSessionStatus.VOID, voidedReason: 'Test', voidedAt: manila('2026-11-02', 11) }),
        stay(0, null, { feeAmount: null, status: ParkingSessionStatus.OPEN }),
        stay(0, manila('2026-11-01', 23, 59), { feeAmount: 999 }),
        stay(0, manila('2026-11-04', 0, 0), { feeAmount: 999 }),
      ],
    });

    const sale = (pass: number, amount: number, paidAt: Date, shiftId: string | null) =>
      db.parkingPassPayment.create({
        data: {
          organizationId,
          passId: floor.passes[pass],
          amount,
          paidAt,
          shiftId,
          method: PaymentMethod.CASH,
          takenById: ana.id,
          anchorDay: 1,
          periodStart: new Date('2026-11-01'),
          periodEnd: new Date('2026-11-30'),
        },
      });
    const soldAtGate = await sale(0, 1500, manila('2026-11-02', 9), floor.shifts[0]);
    await sale(1, 800, new Date('2026-11-03'), null);
    await sale(0, 999, manila('2026-11-04', 1), floor.shifts[0]);
    await db.parkingPassRefund.create({
      data: { organizationId, paymentId: soldAtGate.id, amount: 200, reason: 'Moved out', refundedById: ana.id, createdAt: manila('2026-11-03', 0, 5) },
    });

    const elsewhere = await seedFloor('Parking revenue elsewhere', ana.id);
    await elsewhere.db.parkingSession.createMany({ data: [elsewhere.stay(0, manila('2026-11-02', 10), { feeAmount: 999 })] });

    const tenant = new TenantPrismaService(
      { session: { session: { activeOrganizationId: organizationId } } } as never,
      prisma,
    );
    const propertyScope = {
      assertParkingFilter: () => Promise.resolve(scope),
      resolve: () => Promise.resolve(scope),
    } as unknown as PropertyScopeService;
    overview = new ParkingOverviewService(prisma, tenant, propertyScope, {} as AuditEventsService);
    reports = new ParkingReportsService(tenant, propertyScope, new ParkingPassReportsService(tenant, propertyScope));
  });

  afterEach(() => {
    scope = PropertyScope.ALL;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('charts exits, pass sales and refunds on their Manila day', async () => {
    expect(await dailyRevenue()).toEqual(['2026-11-02: 90.00 + 1500.00', '2026-11-03: 170.25 + 600.00']);
  });

  it('narrows the chart to a terminal, a property, and the caller limits', async () => {
    const atGateA = ['2026-11-02: 50.00 + 1500.00', '2026-11-03: 170.25 + -200.00'];

    expect(await dailyRevenue({ terminalId: floor.terminals[0] })).toEqual(atGateA);
    expect(await dailyRevenue({ propertyId: floor.properties[0] })).toEqual(atGateA);
    // The second pass was sold at the office, on no shift.
    expect(await dailyRevenue({ terminalId: floor.terminals[1] })).toEqual([
      '2026-11-02: 40.00 + 0.00',
      '2026-11-03: 0.00 + 0.00',
    ]);

    scope = PropertyScope.forMember('member', [floor.properties[1]]);
    expect(await dailyRevenue()).toEqual(['2026-11-02: 40.00 + 0.00', '2026-11-03: 0.00 + 800.00']);
    scope = PropertyScope.NONE;
    expect(await dailyRevenue()).toEqual(['2026-11-02: 0.00 + 0.00', '2026-11-03: 0.00 + 0.00']);
  });

  it('totals the report, and has every breakdown add up to it', async () => {
    const report = await reports.getRevenue(WINDOW);

    expect(report.totals).toEqual({
      exits: 5,
      collected: '260.25',
      nonCashCollected: '100.00',
      billedMinutes: 90,
      averageFee: '52.05',
      averageStayMinutes: 18,
      overridden: 1,
    });
    expect(report.net).toBe('2360.25');
    for (const rows of Object.values(report.breakdowns)) {
      expect(rows.reduce((exits, row) => exits + row.exits, 0)).toBe(5);
      expect(rows.reduce((sum, row) => sum.plus(row.collected), new Prisma.Decimal(0)).toFixed(2)).toBe('260.25');
    }
  });

  it('breaks the report down by day, place, attendant, plan and shift', async () => {
    const { breakdowns } = await reports.getRevenue(WINDOW);

    expect(breakdowns.day.map((row) => `${row.key}: ${row.exits}, ${row.collected}`)).toEqual([
      '2026-11-02: 2, 90.00',
      '2026-11-03: 3, 170.25',
    ]);
    expect(lines(breakdowns.property)).toEqual(['Tower A: 4, 220.25', 'Tower B: 1, 40.00']);
    expect(lines(breakdowns.terminal)).toEqual(['Tower A Gate: 4, 220.25', 'Tower B Gate: 1, 40.00']);
    expect(lines(breakdowns.attendant)).toEqual([
      'Ana Attendant: 3, 150.00',
      'Ben Attendant: 1, 70.25',
      'Attendant no longer on file: 1, 40.00',
    ]);
    expect(lines(breakdowns['rate-plan'])).toEqual([
      'Hourly: 3, 220.25',
      'Rate plan not recorded: 1, 40.00',
      'Monthly pass: 1, 0.00',
    ]);
    // Two attendants took exits on the first shift. Its row is named after the first of them.
    expect(breakdowns.shift.map((row) => [row.exits, row.collected, row.sublabel])).toEqual([
      [4, '220.25', 'Ana Attendant'],
      [1, '40.00', null],
    ]);
  });

  it('keeps the report to a terminal and to the caller limits', async () => {
    expect((await reports.getRevenue({ ...WINDOW, terminalId: floor.terminals[1] })).totals.collected).toBe('40.00');

    scope = PropertyScope.forMember('member', [floor.properties[1]]);
    const limited = await reports.getRevenue(WINDOW);
    expect(limited.totals).toMatchObject({ exits: 1, collected: '40.00' });
    expect(limited.net).toBe('840.00');
  });

  it('answers zeros for a period with no exits', async () => {
    const quiet = await reports.getRevenue({ from: '2026-10-01', to: '2026-10-02' });

    expect(quiet.totals).toMatchObject({ exits: 0, collected: '0.00', averageFee: '0.00', averageStayMinutes: 0 });
    expect(Object.values(quiet.breakdowns).every((rows) => rows.length === 0)).toBe(true);
  });

  /** An organization with two properties, each with a terminal, an open shift and a pass. */
  async function seedFloor(name: string, attendantId: string) {
    const { id: organizationId } = await prisma.organization.create({
      data: { name, slug: `parking-revenue-${randomUUID()}` },
    });
    const db = withTenantContext(prisma, organizationId);
    const type = await db.propertyType.create({ data: { organizationId, name: 'Mixed use' } });
    const car = await db.vehicleType.create({ data: { organizationId, name: 'Car' } });
    const properties: string[] = [];
    const terminals: string[] = [];
    const shifts: string[] = [];
    const passes: string[] = [];
    for (const letter of ['A', 'B']) {
      const property = await db.property.create({
        data: { organizationId, propertyTypeId: type.id, name: `Tower ${letter}`, addressLine: '1 Test Street', city: 'Manila', mode: PropertyMode.RENTAL },
      });
      const terminal = await db.parkingTerminal.create({
        data: { organizationId, propertyId: property.id, name: `Tower ${letter} Gate` },
      });
      const shift = await db.parkingShift.create({ data: { organizationId, terminalId: terminal.id, attendantId } });
      const pass = await db.parkingPass.create({
        data: {
          organizationId,
          propertyId: property.id,
          vehicleTypeId: car.id,
          plateDisplay: `PSS 10${letter}`,
          plateKey: `PSS10${letter}`,
          holderName: 'Pass Holder',
          paidUntil: new Date('2026-12-31'),
        },
      });
      properties.push(property.id);
      terminals.push(terminal.id);
      shifts.push(shift.id);
      passes.push(pass.id);
    }

    let ticket = 0;
    /** A stay at one of the terminals, paid in cash on the hourly plan unless told otherwise. */
    const stay = (
      at: 0 | 1,
      exitAt: Date | null,
      overrides: Partial<Prisma.ParkingSessionCreateManyInput>,
    ): Prisma.ParkingSessionCreateManyInput => {
      ticket += 1;
      return {
        organizationId,
        ticketCode: `PR-${ticket}-${randomUUID().slice(0, 8)}`,
        plateNumber: `ABC ${ticket}`,
        status: ParkingSessionStatus.PAID,
        entryAt: manila('2026-11-01', 8),
        exitAt,
        ...(exitAt && { paymentMethod: PaymentMethod.CASH }),
        ratePlanName: exitAt ? 'Hourly' : null,
        terminalId: terminals[at],
        vehicleTypeId: car.id,
        entryShiftId: shifts[at],
        entryAttendantId: attendantId,
        exitShiftId: exitAt ? shifts[at] : null,
        exitAttendantId: exitAt ? attendantId : null,
        ...overrides,
      };
    };
    return { organizationId, db, properties, terminals, shifts, passes, stay };
  }
});
