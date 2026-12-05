import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { manilaDayRange } from '../../common/utils/date.util';
import { limitedTo, propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { PropertyScope } from '../../core/auth/property-scope';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditEventsService } from '../audit-events/audit-events.service';
import { ParkingRevenueGranularity } from './dto/filter-parking-revenue-trends.dto';
import { ParkingOverviewService } from './parking-overview.service';

const WINDOW = { from: '2026-11-01', to: '2026-11-07' };

describe('ParkingOverviewService peak hours', () => {
  const SET_ORG = Symbol('set_config');
  const client = {
    $executeRaw: jest.fn(() => SET_ORG),
    $queryRaw: jest.fn((query: Prisma.Sql) => query),
    $transaction: jest.fn(),
  };

  /** The terminal a limited caller names is looked up to check its property. */
  const terminals = { parkingTerminal: { findFirst: jest.fn().mockResolvedValue({ propertyId: 'prop-1' }) } };

  const serviceFor = (scope: PropertyScope = PropertyScope.ALL) =>
    new ParkingOverviewService(
      {} as PrismaService,
      { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
      propertyScopeServiceFor(scope, { client: { ...terminals, resident: { count: () => Promise.resolve(1) } } }),
      {} as AuditEventsService,
    );

  /** The aggregate the last call sent, with its bound values. */
  const sentQuery = (): Prisma.Sql => client.$queryRaw.mock.calls.at(-1)?.[0] as Prisma.Sql;

  beforeEach(() => {
    jest.useRealTimers();
    client.$executeRaw.mockClear();
    client.$queryRaw.mockClear();
    client.$transaction.mockReset();
    client.$transaction.mockResolvedValue([
      1,
      [
        { kind: 'arrival', hour: 8, stays: 4 },
        { kind: 'exit', hour: 17, stays: 3 },
      ],
    ]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('reads the hours over the revenue trends window, with the organization set on the same batch', async () => {
    const result = await serviceFor().getPeakHours({ from: '2026-11-01', to: '2026-11-30' });
    const { start, end } = manilaDayRange('2026-11-01', '2026-11-30');

    const [batch] = client.$transaction.mock.calls[0] as [unknown[]];
    expect(batch[0]).toBe(SET_ORG);
    expect(client.$executeRaw.mock.calls[0]).toContain('org-1');
    expect(sentQuery().values).toEqual(expect.arrayContaining(['org-1', start.toISOString(), end.toISOString()]));
    expect(result).toMatchObject({ from: '2026-11-01', to: '2026-11-30', arrivals: 4, exits: 3 });
    expect(result.hours[8]).toEqual({ hour: 8, arrivals: 4, exits: 0 });
    expect(result.hours[17]).toEqual({ hour: 17, arrivals: 0, exits: 3 });
  });

  it('defaults to the same lookback as revenue trends for each granularity', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-05T02:00:00.000Z'), doNotFake: ['nextTick', 'setImmediate'] });
    const service = serviceFor();

    await expect(service.getPeakHours({})).resolves.toMatchObject({ from: '2026-11-06', to: '2026-12-05' });
    await expect(service.getPeakHours({ granularity: ParkingRevenueGranularity.WEEKLY })).resolves.toMatchObject({
      from: '2026-09-14',
      to: '2026-12-05',
    });
    await expect(service.getPeakHours({ granularity: ParkingRevenueGranularity.MONTHLY })).resolves.toMatchObject({
      from: '2026-01-01',
      to: '2026-12-05',
    });
  });

  it('passes the terminal and property filters and the caller limits into the aggregate', async () => {
    await serviceFor(limitedTo('prop-1')).getPeakHours({ ...WINDOW, propertyId: 'prop-1', terminalId: 'terminal-1' });

    expect(sentQuery().values).toEqual(expect.arrayContaining(['prop-1', 'terminal-1']));
    expect(sentQuery().sql).toContain('WHERE property_id IN (?)');
  });

  it('refuses a property outside the caller limits before reading anything', async () => {
    await expect(
      serviceFor(limitedTo('prop-1')).getPeakHours({ ...WINDOW, propertyId: 'prop-2' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(client.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a range that ends before it starts', async () => {
    await expect(serviceFor().getPeakHours({ from: '2026-11-30', to: '2026-11-01' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
