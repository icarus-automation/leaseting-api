import { PricingBasis, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { AssociationDuesBillingService } from './association-dues-billing.service';

jest.mock('../../core/database/tenant-context', () => ({
  withTenantContext: (prisma: unknown) => prisma,
}));

interface OwnershipRow {
  id: string;
  residentId: string;
  startDate: Date;
  unit: {
    floorAreaSqm: Prisma.Decimal | null;
    property: {
      duesPricingBasis: PricingBasis;
      duesAmount: Prisma.Decimal | null;
      duesRatePerSqm: Prisma.Decimal | null;
      duesDueDay: number;
    };
  };
}

const owner = (overrides: Partial<OwnershipRow> = {}): OwnershipRow => ({
  id: 'ownership-1',
  residentId: 'resident-1',
  startDate: new Date('2026-07-01'),
  unit: {
    floorAreaSqm: new Prisma.Decimal(40),
    property: {
      duesPricingBasis: PricingBasis.FIXED,
      duesAmount: new Prisma.Decimal(1500),
      duesRatePerSqm: null,
      duesDueDay: 15,
    },
  },
  ...overrides,
});

describe('AssociationDuesBillingService.runForOrganization', () => {
  afterEach(() => jest.restoreAllMocks());

  const setup = (options: {
    today?: string;
    ownerships?: OwnershipRow[];
    existing?: { ownershipId: string | null; billingPeriod: Date | null }[];
    createdCount?: number;
  } = {}) => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(`${options.today ?? '2026-07-08'}T04:00:00Z`));
    const createdRows: Prisma.BillCreateManyInput[] = [];
    const createMany = jest.fn(({ data }: { data: Prisma.BillCreateManyInput[] }) => {
      createdRows.push(...data);
      return {
      count: options.createdCount ?? data.length,
      };
    });
    const prisma = {
      unitOwnership: { findMany: jest.fn().mockResolvedValue(options.ownerships ?? [owner()]) },
      bill: {
        findMany: jest.fn().mockResolvedValue(options.existing ?? []),
        createMany,
      },
    } as unknown as PrismaService;
    return { service: new AssociationDuesBillingService(prisma), createMany, createdRows };
  };

  it('creates a fixed monthly dues bill once for its ownership and period', async () => {
    const { service, createdRows } = setup();

    expect(await service.runForOrganization('org-1')).toEqual({ created: 1, skipped: 0 });
    expect(createdRows[0]).toMatchObject({
      residentId: 'resident-1',
      leaseId: null,
      ownershipId: 'ownership-1',
      type: 'ASSOCIATION_DUES',
    });
    expect(new Prisma.Decimal(createdRows[0].amount as Prisma.Decimal).toFixed(2)).toBe('1500.00');
    expect((createdRows[0].billingPeriod as Date).toISOString().slice(0, 10)).toBe('2026-07-01');
  });

  it('multiplies the condo rate by the unit floor area for per-sqm dues', async () => {
    const ownership = owner({
      unit: {
        floorAreaSqm: new Prisma.Decimal('42.5'),
        property: {
          duesPricingBasis: PricingBasis.PER_SQM,
          duesAmount: null,
          duesRatePerSqm: new Prisma.Decimal(30),
          duesDueDay: 15,
        },
      },
    });
    const { service, createdRows } = setup({ ownerships: [ownership] });

    await service.runForOrganization('org-1');
    expect(new Prisma.Decimal(createdRows[0].amount as Prisma.Decimal).toFixed(2)).toBe('1275.00');
  });

  it('never creates dues whose due date is before the ownership start', async () => {
    const { service, createMany } = setup({ ownerships: [owner({ startDate: new Date('2026-07-20') })] });

    expect(await service.runForOrganization('org-1')).toEqual({ created: 0, skipped: 0 });
    expect(createMany).not.toHaveBeenCalled();
  });

  it('starts a resale buyer at the first due date on or after transfer and leaves old bills alone', async () => {
    const buyer = owner({
      id: 'ownership-new',
      residentId: 'resident-new',
      startDate: new Date('2026-07-20'),
      unit: { ...owner().unit, property: { ...owner().unit.property, duesDueDay: 5 } },
    });
    const { service, createdRows } = setup({ today: '2026-07-29', ownerships: [buyer] });

    await service.runForOrganization('org-1');
    expect(createdRows).toHaveLength(1);
    expect(createdRows[0]).toMatchObject({ ownershipId: 'ownership-new', residentId: 'resident-new' });
    expect((createdRows[0].dueDate as Date).toISOString().slice(0, 10)).toBe('2026-08-05');
  });

  it('is idempotent when the ownership period already exists or a concurrent run wins', async () => {
    const period = new Date('2026-07-01');
    const existing = [{ ownershipId: 'ownership-1', billingPeriod: period }];
    const first = setup({ existing });
    expect(await first.service.runForOrganization('org-1')).toEqual({ created: 0, skipped: 1 });
    expect(first.createMany).not.toHaveBeenCalled();

    const concurrent = setup({ createdCount: 0 });
    expect(await concurrent.service.runForOrganization('org-1')).toEqual({ created: 0, skipped: 1 });
  });

  it('previews the count the run would create, skips billed periods, and writes nothing', async () => {
    const perSqm = owner({
      id: 'ownership-2',
      unit: {
        floorAreaSqm: new Prisma.Decimal(40),
        property: {
          duesPricingBasis: PricingBasis.PER_SQM,
          duesAmount: null,
          duesRatePerSqm: new Prisma.Decimal(55),
          duesDueDay: 10,
        },
      },
    });
    const unpriced = owner({
      id: 'ownership-3',
      unit: {
        floorAreaSqm: null,
        property: { duesPricingBasis: PricingBasis.PER_SQM, duesAmount: null, duesRatePerSqm: null, duesDueDay: 10 },
      },
    });
    const billed = [{ ownershipId: 'ownership-1', billingPeriod: new Date('2026-07-01') }];

    const preview = setup({ ownerships: [owner(), perSqm, unpriced], existing: billed });
    expect(await preview.service.previewForOrganization('org-1')).toEqual({ count: 1 });
    expect(preview.createMany).not.toHaveBeenCalled();

    const run = setup({ ownerships: [owner(), perSqm, unpriced], existing: billed });
    expect(await run.service.runForOrganization('org-1')).toEqual({ created: 1, skipped: 1 });
  });
});
