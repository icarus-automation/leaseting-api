import { BadRequestException, ForbiddenException, ValidationPipe } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { manilaDayRange } from '../../common/utils/date.util';
import { limitedTo, propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditEventsService } from '../audit-events/audit-events.service';
import { FilterParkingRevenueTrendsDTO, ParkingRevenueGranularity } from './dto/filter-parking-revenue-trends.dto';
import { ParkingOverviewService } from './parking-overview.service';

describe('ParkingOverviewService revenue trends', () => {
  /** The two halves of the batch, handed back as given, so a test can read the SQL that was sent. */
  const client = {
    $executeRaw: jest.fn((_text: TemplateStringsArray, ...values: unknown[]) => ({ values })),
    $queryRaw: jest.fn((query: Prisma.Sql) => query),
    $transaction: jest.fn(),
  };
  // Trends only read: nothing here writes, so there is no audit event either.
  const unusedPrisma = {} as PrismaService;
  const unusedAudit = {} as AuditEventsService;
  const service = new ParkingOverviewService(
    unusedPrisma,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
    unusedAudit,
  );

  const pesos = (amount: string) => new Prisma.Decimal(amount);
  /** The query text on one line, and its bound values. */
  const sentQuery = () => {
    const [[batch]] = client.$transaction.mock.calls as [[[{ values: unknown[] }, Prisma.Sql]]];
    return { organization: batch[0].values, sql: batch[1].sql.replace(/\s+/g, ' '), values: batch[1].values };
  };
  const range = { from: '2026-11-01', to: '2026-12-07' };

  beforeEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
    client.$transaction.mockResolvedValue([
      1,
      [
        { source: 'session', day: '2026-12-02', amount: pesos('100.00') },
        { source: 'session', day: '2026-12-03', amount: pesos('40.00') },
        { source: 'pass', day: '2026-11-20', amount: pesos('800.00') },
        { source: 'pass', day: '2026-12-02', amount: pesos('1500.00') },
        { source: 'pass', day: '2026-12-03', amount: pesos('-200.00') },
      ],
    ]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('adds the days up into days, weeks, and months', async () => {
    const daily = await service.getRevenueTrends({ ...range, granularity: ParkingRevenueGranularity.DAILY });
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
    expect(client.$transaction).not.toHaveBeenCalled();
  });

  it('reads one organization, paid exits only, over the Manila days of the range', async () => {
    await service.getRevenueTrends(range);
    const { start, end } = manilaDayRange(range.from, range.to);
    const { organization, sql, values } = sentQuery();

    expect(client.$transaction).toHaveBeenCalledTimes(1);
    expect(organization).toEqual(['org-1']);
    expect(sql).toContain("s.status = 'PAID'");
    expect(sql).toContain('s.organization_id = ?');
    expect(sql.match(/p\.organization_id = \?/g)).toHaveLength(2);
    expect(sql).not.toContain('property_id');
    expect(sql).not.toContain('terminal_id');
    expect(values).toEqual(expect.arrayContaining(['org-1', start.toISOString(), end.toISOString()]));
  });

  it('keeps a property and a terminal on the exit, the pass sale, and the refund', async () => {
    await service.getRevenueTrends({ ...range, propertyId: 'prop-1', terminalId: 'term-1' });
    const { sql, values } = sentQuery();

    expect(sql.match(/s\.terminal_id = \?/g)).toHaveLength(1);
    expect(sql.match(/FROM parking_terminals WHERE property_id IN \(\?\)/g)).toHaveLength(1);
    expect(sql.match(/FROM parking_passes WHERE property_id IN \(\?\)/g)).toHaveLength(2);
    expect(sql.match(/FROM parking_shifts WHERE terminal_id = \?/g)).toHaveLength(2);
    expect(values.filter((value) => value === 'prop-1')).toHaveLength(3);
    expect(values.filter((value) => value === 'term-1')).toHaveLength(3);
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
    expect(client.$transaction).not.toHaveBeenCalled();
  });

  it('narrows a limited caller to their properties when they name none', async () => {
    const limited = new ParkingOverviewService(
      unusedPrisma,
      { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
      propertyScopeServiceFor(limitedTo('prop-1')),
      unusedAudit,
    );

    await limited.getRevenueTrends({ from: '2026-12-01', to: '2026-12-03' });

    const { sql, values } = sentQuery();
    expect(sql.match(/property_id IN \(\?\)/g)).toHaveLength(3);
    expect(values.filter((value) => value === 'prop-1')).toHaveLength(3);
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
