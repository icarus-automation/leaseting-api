import { Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { RentBillingService } from './rent-billing.service';

jest.mock('../../core/database/tenant-context', () => ({
  withTenantContext: (prisma: unknown) => prisma,
}));

interface LeaseRow {
  id: string;
  residentId: string;
  monthlyRent: Prisma.Decimal;
  dueDay: number;
  startDate: Date;
  endDate: Date;
}

const firstCallRows = (mock: jest.Mock): Prisma.BillCreateManyInput[] =>
  (mock.mock.calls as [[{ data: Prisma.BillCreateManyInput[] }]])[0][0].data;

const lease = (overrides: Partial<LeaseRow> = {}): LeaseRow => ({
  id: 'lease-1',
  residentId: 'resident-1',
  monthlyRent: new Prisma.Decimal(12000),
  dueDay: 15,
  startDate: new Date('2026-01-01'),
  endDate: new Date('2026-12-31'),
  ...overrides,
});

describe('RentBillingService.runForOrganization', () => {
  const setup = (options: {
    today: string;
    leases: LeaseRow[];
    existingBills?: { leaseId: string; dueDate: Date }[];
  }) => {
    jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse(`${options.today}T04:00:00Z`));

    const createMany = jest.fn().mockImplementation(({ data }: { data: unknown[] }) => ({
      count: data.length,
    }));
    const prisma = {
      lease: { findMany: jest.fn().mockResolvedValue(options.leases) },
      bill: {
        findMany: jest.fn().mockResolvedValue(options.existingBills ?? []),
        createMany,
      },
    } as unknown as PrismaService;

    return { service: new RentBillingService(prisma), createMany };
  };

  afterEach(() => jest.restoreAllMocks());

  it('creates the bill once inside the 7-day lead window', async () => {
    const { service, createMany } = setup({
      today: '2026-07-08',
      leases: [lease({ startDate: new Date('2026-07-01') })],
    });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ created: 1, skipped: 0 });
    const rows = firstCallRows(createMany);
    expect(rows).toHaveLength(1);
    expect((rows[0].dueDate as Date).toISOString().slice(0, 10)).toBe('2026-07-15');
    expect((rows[0].billingPeriod as Date).toISOString().slice(0, 10)).toBe('2026-07-01');
    expect(rows[0].type).toBe('RENT');
    expect(rows[0].residentId).toBe('resident-1');
    expect(rows[0].leaseId).toBe('lease-1');
  });

  it('does nothing when the due date is still beyond the lead window', async () => {
    const { service, createMany } = setup({
      today: '2026-07-07',
      leases: [lease({ startDate: new Date('2026-07-01') })],
    });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ created: 0, skipped: 0 });
    expect(createMany).not.toHaveBeenCalled();
  });

  it('reaches into next month for early-month due days', async () => {
    const { service, createMany } = setup({
      today: '2026-07-28',
      leases: [lease({ dueDay: 3, startDate: new Date('2026-07-01') })],
    });
    await service.runForOrganization('org-1');

    const rows = firstCallRows(createMany);
    expect(rows.map((row) => (row.dueDate as Date).toISOString().slice(0, 10))).toEqual([
      '2026-07-03',
      '2026-08-03',
    ]);
  });

  it('catches up the previous month after downtime, but no further back', async () => {
    const { service, createMany } = setup({ today: '2026-07-02', leases: [lease({ dueDay: 20 })] });
    await service.runForOrganization('org-1');

    const rows = firstCallRows(createMany);
    expect(rows.map((row) => (row.dueDate as Date).toISOString().slice(0, 10))).toEqual(['2026-06-20']);
  });

  it('clamps due day 31 to the month length', async () => {
    const { service, createMany } = setup({
      today: '2026-06-25',
      leases: [lease({ dueDay: 31, startDate: new Date('2026-06-01') })],
    });
    await service.runForOrganization('org-1');

    const rows = firstCallRows(createMany);
    expect(rows).toHaveLength(1);
    expect((rows[0].dueDate as Date).toISOString().slice(0, 10)).toBe('2026-06-30');
  });

  it('never bills before the lease starts or after it ends', async () => {
    const { service, createMany } = setup({
      today: '2026-07-08',
      leases: [
        lease({ id: 'starts-later', startDate: new Date('2026-07-20') }),
        lease({ id: 'ends-first', startDate: new Date('2026-07-01'), endDate: new Date('2026-07-10') }),
      ],
    });
    const result = await service.runForOrganization('org-1');

    expect(result.created).toBe(0);
    expect(createMany).not.toHaveBeenCalled();
  });

  it('skips months already billed by hand (no billingPeriod on the manual bill)', async () => {
    const { service, createMany } = setup({
      today: '2026-07-08',
      leases: [lease({ startDate: new Date('2026-07-01') })],
      existingBills: [{ leaseId: 'lease-1', dueDate: new Date('2026-07-15') }],
    });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ created: 0, skipped: 1 });
    expect(createMany).not.toHaveBeenCalled();
  });

  it('counts constraint-deduplicated rows as skipped (second run is a no-op)', async () => {
    const { service, createMany } = setup({
      today: '2026-07-08',
      leases: [lease({ startDate: new Date('2026-07-01') })],
    });
    createMany.mockResolvedValueOnce({ count: 0 });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ created: 0, skipped: 1 });
  });
});

describe('RentBillingService.previewForOrganization', () => {
  const setup = (options: {
    today: string;
    leases: LeaseRow[];
    existingBills?: { leaseId: string; dueDate: Date }[];
  }) => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(`${options.today}T04:00:00Z`));
    const createMany = jest.fn().mockImplementation(({ data }: { data: unknown[] }) => ({ count: data.length }));
    const prisma = {
      lease: { findMany: jest.fn().mockResolvedValue(options.leases) },
      bill: { findMany: jest.fn().mockResolvedValue(options.existingBills ?? []), createMany },
    } as unknown as PrismaService;
    return { service: new RentBillingService(prisma), createMany };
  };

  afterEach(() => jest.restoreAllMocks());

  it('counts the bills the run would create and writes nothing', async () => {
    const options = {
      today: '2026-07-28',
      leases: [
        lease({ id: 'early-due', dueDay: 3, startDate: new Date('2026-07-01') }),
        lease({ id: 'not-yet', dueDay: 20, startDate: new Date('2026-07-01') }),
      ],
    };
    const preview = setup(options);
    expect(await preview.service.previewForOrganization('org-1')).toEqual({ count: 3 });
    expect(preview.createMany).not.toHaveBeenCalled();

    const run = setup(options);
    expect((await run.service.runForOrganization('org-1')).created).toBe(3);
  });

  it('leaves out months already billed, like the run does', async () => {
    const { service } = setup({
      today: '2026-07-08',
      leases: [lease({ startDate: new Date('2026-07-01') })],
      existingBills: [{ leaseId: 'lease-1', dueDate: new Date('2026-07-15') }],
    });

    expect(await service.previewForOrganization('org-1')).toEqual({ count: 0 });
  });

  it('is zero when there are no active leases', async () => {
    const { service } = setup({ today: '2026-07-08', leases: [] });

    expect(await service.previewForOrganization('org-1')).toEqual({ count: 0 });
  });
});
