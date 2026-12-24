import { BadRequestException, ForbiddenException, ValidationPipe } from '@nestjs/common';
import { ParkingSessionStatus, Prisma } from '@prisma/client';

import { manilaDayRange } from '../../common/utils/date.util';
import { limitedTo, propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditEventsService } from '../audit-events/audit-events.service';
import { FilterParkingRevenueTrendsDTO, ParkingRevenueGranularity } from './dto/filter-parking-revenue-trends.dto';
import { ParkingOverviewService } from './parking-overview.service';

describe('ParkingOverviewService revenue trends', () => {
  const client = {
    parkingSession: { findMany: jest.fn() },
    parkingPassPayment: { findMany: jest.fn() },
    parkingPassRefund: { findMany: jest.fn() },
  };
  // Trends only read: nothing here opens a transaction or writes an audit event.
  const unusedPrisma = {} as PrismaService;
  const unusedAudit = {} as AuditEventsService;
  const service = new ParkingOverviewService(
    unusedPrisma,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
    unusedAudit,
  );

  const pesos = (amount: string) => new Prisma.Decimal(amount);
  /** A UTC instant whose Manila clock reads `day` at `hour`:`minute`. */
  const manila = (day: string, hour = 9, minute = 0): Date => {
    const [year, month, date] = day.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, date, hour - 8, minute));
  };
  const range = { from: '2026-11-01', to: '2026-12-07' };

  beforeEach(() => {
    jest.useRealTimers();
    client.parkingSession.findMany.mockReset();
    client.parkingPassPayment.findMany.mockReset();
    client.parkingPassRefund.findMany.mockReset();
    client.parkingSession.findMany.mockResolvedValue([
      {
        status: ParkingSessionStatus.OPEN,
        exitAt: manila('2026-12-02'),
        feeAmount: pesos('500.00'),
      },
      {
        status: ParkingSessionStatus.VOID,
        exitAt: manila('2026-12-02'),
        feeAmount: pesos('999.00'),
      },
      {
        status: ParkingSessionStatus.PAID,
        exitAt: manila('2026-12-02', 10),
        feeAmount: pesos('100.00'),
      },
      // 16:30 UTC on Dec 2 is 00:30 Manila on Dec 3.
      {
        status: ParkingSessionStatus.PAID,
        exitAt: manila('2026-12-03', 0, 30),
        feeAmount: pesos('40.00'),
      },
      {
        status: ParkingSessionStatus.PAID,
        exitAt: null,
        feeAmount: pesos('15.00'),
      },
    ]);
    client.parkingPassPayment.findMany.mockResolvedValue([
      // Entered on Dec 5 for a payment taken on Nov 20: its revenue belongs to November.
      { paidAt: new Date('2026-11-20'), createdAt: manila('2026-12-05', 15), amount: pesos('800.00') },
      { paidAt: manila('2026-12-02', 11), createdAt: manila('2026-12-02', 11), amount: pesos('1500.00') },
    ]);
    client.parkingPassRefund.findMany.mockResolvedValue([
      { createdAt: manila('2026-12-03', 9), amount: pesos('200.00') },
    ]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('adds paid exits and pass sales, and leaves open, void, and unpaid money out', async () => {
    const daily = await service.getRevenueTrends({ ...range, granularity: ParkingRevenueGranularity.DAILY });
    const { start, end } = manilaDayRange(range.from, range.to);

    expect(client.parkingSession.findMany).toHaveBeenCalledWith({
      where: { status: ParkingSessionStatus.PAID, exitAt: { gte: start, lt: end } },
      select: { status: true, exitAt: true, feeAmount: true },
    });
    expect(client.parkingPassPayment.findMany).toHaveBeenCalledWith({
      where: { AND: [{ pass: {} }, { paidAt: { gte: start, lt: end } }] },
      select: { paidAt: true, amount: true },
    });
    expect(client.parkingPassRefund.findMany).toHaveBeenCalledWith({
      where: { createdAt: { gte: start, lt: end }, payment: { pass: {} } },
      select: { createdAt: true, amount: true },
    });

    const point = (bucket: string) => daily.points.find((row) => row.bucket === bucket);
    expect(daily.points).toHaveLength(37);
    expect(point('2026-11-01')).toMatchObject({ sessionRevenue: '0.00', passRevenue: '0.00', revenue: '0.00' });
    expect(point('2026-11-20')).toMatchObject({ sessionRevenue: '0.00', passRevenue: '800.00', revenue: '800.00' });
    expect(point('2026-12-02')).toMatchObject({
      sessionRevenue: '100.00',
      passRevenue: '1500.00',
      revenue: '1600.00',
    });
    expect(point('2026-12-03')).toMatchObject({
      sessionRevenue: '40.00',
      passRevenue: '-200.00',
      revenue: '-160.00',
    });
    expect(daily.total).toBe('2240.00');

    const weekly = await service.getRevenueTrends({ ...range, granularity: ParkingRevenueGranularity.WEEKLY });
    expect(weekly.points.map((row) => [row.bucket, row.revenue])).toEqual([
      ['2026-10-26', '0.00'],
      ['2026-11-02', '0.00'],
      ['2026-11-09', '0.00'],
      ['2026-11-16', '800.00'],
      ['2026-11-23', '0.00'],
      ['2026-11-30', '1440.00'],
      ['2026-12-07', '0.00'],
    ]);
    expect(weekly.total).toBe('2240.00');

    const monthly = await service.getRevenueTrends({ ...range, granularity: ParkingRevenueGranularity.MONTHLY });
    expect(monthly.points).toEqual([
      {
        bucket: '2026-11',
        startsOn: '2026-11-01',
        endsOn: '2026-11-30',
        sessionRevenue: '0.00',
        passRevenue: '800.00',
        revenue: '800.00',
      },
      {
        bucket: '2026-12',
        startsOn: '2026-12-01',
        endsOn: '2026-12-07',
        sessionRevenue: '140.00',
        passRevenue: '1300.00',
        revenue: '1440.00',
      },
    ]);
    expect(monthly.total).toBe('2240.00');
  });

  it('uses Manila today when the chart is opened with no dates', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-02T20:00:00.000Z') });

    const trends = await service.getRevenueTrends({});

    expect(trends.granularity).toBe(ParkingRevenueGranularity.DAILY);
    expect(trends.from).toBe('2026-11-04');
    expect(trends.to).toBe('2026-12-03');
    expect(trends.points).toHaveLength(30);
    expect(trends.points[0].bucket).toBe('2026-11-04');
    expect(trends.points.at(-1)?.bucket).toBe('2026-12-03');
  });

  it('refuses an inverted range before it queries', async () => {
    await expect(service.getRevenueTrends({ from: '2026-12-04', to: '2026-12-01' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(client.parkingSession.findMany).not.toHaveBeenCalled();
  });

  it('keeps a property and a terminal on the exit and the pass sale', async () => {
    await service.getRevenueTrends({
      ...range,
      propertyId: 'prop-1',
      terminalId: 'term-1',
    });
    const { start, end } = manilaDayRange(range.from, range.to);
    const passAtTerminal = { pass: { propertyId: 'prop-1' }, shift: { terminalId: 'term-1' } };

    expect(client.parkingSession.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: ParkingSessionStatus.PAID,
          exitAt: { gte: start, lt: end },
          terminalId: 'term-1',
          terminal: { propertyId: 'prop-1' },
        },
      }),
    );
    expect(client.parkingPassPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [passAtTerminal, { paidAt: { gte: start, lt: end } }] },
      }),
    );
    expect(client.parkingPassRefund.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { createdAt: { gte: start, lt: end }, payment: passAtTerminal },
      }),
    );
  });

  it('refuses a property outside the caller limits', async () => {
    const limited = new ParkingOverviewService(
      unusedPrisma,
      { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
      propertyScopeServiceFor(limitedTo('prop-1')),
      unusedAudit,
    );

    await expect(
      limited.getRevenueTrends({ propertyId: 'prop-2', from: '2026-12-01', to: '2026-12-03' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(client.parkingSession.findMany).not.toHaveBeenCalled();
  });

  it('narrows a limited caller to their properties when they name none', async () => {
    const limited = new ParkingOverviewService(
      unusedPrisma,
      { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
      propertyScopeServiceFor(limitedTo('prop-1')),
      unusedAudit,
    );

    await limited.getRevenueTrends({ from: '2026-12-01', to: '2026-12-03' });

    expect(client.parkingSession.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            expect.objectContaining({ status: ParkingSessionStatus.PAID }) as object,
            { terminal: { propertyId: { in: ['prop-1'] } } },
          ],
        },
      }),
    );
    expect(client.parkingPassPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { pass: { AND: [{}, { propertyId: { in: ['prop-1'] } }] } },
            expect.objectContaining({ paidAt: expect.any(Object) as object }) as object,
          ],
        },
      }),
    );
  });
});

describe('revenue trends query', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const validate = (query: object) =>
    pipe.transform(query, { type: 'query', metatype: FilterParkingRevenueTrendsDTO });

  it.each([
    { granularity: 'yearly' },
    { from: '2026-02-31', to: '2026-03-01' },
    { from: '2026-12-01T00:00:00.000Z', to: '2026-12-03' },
    { propertyId: 'not-a-uuid' },
    { organizationId: 'another-org' },
  ])('rejects malformed query %j', async (query) => {
    await expect(validate(query)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts the chart period, Manila dates, and a property', async () => {
    await expect(
      validate({
        granularity: 'weekly',
        from: '2026-11-30',
        to: '2026-12-06',
        propertyId: 'c8d12a5d-f07e-4b80-b1e6-d85e5b29cb94',
      }),
    ).resolves.toMatchObject({
      granularity: ParkingRevenueGranularity.WEEKLY,
      from: '2026-11-30',
      to: '2026-12-06',
    });
  });
});
