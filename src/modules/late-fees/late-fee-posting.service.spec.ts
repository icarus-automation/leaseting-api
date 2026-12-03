import { LateFeeBasis, LateFeePolicySource, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { LateFeePostingService } from './late-fee-posting.service';

jest.mock('../../core/database/tenant-context', () => ({
  withTenantContext: (prisma: unknown) => prisma,
}));

const firstCallRows = (mock: jest.Mock): Prisma.BillCreateManyInput[] =>
  (mock.mock.calls as [[{ data: Prisma.BillCreateManyInput[] }]])[0][0].data;

const orgRuleOn = {
  isEnabled: true,
  graceDays: 5,
  basis: LateFeeBasis.FIXED,
  fixedAmount: new Prisma.Decimal('500.00'),
  percentRate: null,
};

/** The policy locked on a lease when its late fees were turned on. */
const lockedFixed = {
  lateFeeSource: LateFeePolicySource.CUSTOM,
  lateFeeGraceDays: 3,
  lateFeeBasis: LateFeeBasis.FIXED,
  lateFeeFixedAmount: new Prisma.Decimal('750.00'),
  lateFeePercentRate: null,
};

type LockedPolicy = Omit<typeof lockedFixed, 'lateFeeBasis' | 'lateFeeFixedAmount' | 'lateFeePercentRate' | 'lateFeeSource'> & {
  lateFeeSource: LateFeePolicySource;
  lateFeeBasis: LateFeeBasis;
  lateFeeFixedAmount: Prisma.Decimal | null;
  lateFeePercentRate: Prisma.Decimal | null;
};

const leaseRent = (overrides: Partial<{ dueDate: Date; lease: LockedPolicy; paid: string }> = {}) => ({
  id: 'rent-1',
  residentId: 'resident-1',
  leaseId: 'lease-1',
  ownershipId: null,
  amount: new Prisma.Decimal('12000.00'),
  dueDate: overrides.dueDate ?? new Date('2026-07-01'),
  payments: overrides.paid ? [{ amount: new Prisma.Decimal(overrides.paid) }] : [],
  lease: overrides.lease ?? lockedFixed,
});

const ownershipDues = {
  id: 'dues-1',
  residentId: 'owner-1',
  leaseId: null,
  ownershipId: 'ownership-1',
  amount: new Prisma.Decimal('3000.00'),
  dueDate: new Date('2026-07-01'),
  payments: [] as { amount: Prisma.Decimal }[],
};

type Where = { lease?: unknown; ownershipId?: unknown; dueDate: { lte: Date }; isDeposit?: boolean; type: { in: string[] } };

describe('LateFeePostingService.runForOrganization', () => {
  const setup = (options: {
    today: string;
    rule?: typeof orgRuleOn | { isEnabled: false } | null;
    leaseBills?: ReturnType<typeof leaseRent>[];
    ownershipBills?: (typeof ownershipDues)[];
  }) => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(`${options.today}T04:00:00Z`));

    const createMany = jest.fn().mockImplementation(({ data }: { data: unknown[] }) => ({ count: data.length }));
    const findMany = jest.fn().mockImplementation(({ where }: { where: Where }) =>
      Promise.resolve(where.lease ? (options.leaseBills ?? []) : (options.ownershipBills ?? [])),
    );
    const prisma = {
      lateFeeRule: { findUnique: jest.fn().mockResolvedValue(options.rule ?? null) },
      bill: { findMany, createMany },
      chargeItem: {
        findFirst: jest.fn().mockResolvedValue({ id: 'late-fee-item', name: 'Late fee', billType: 'OTHER' }),
        upsert: jest.fn(),
      },
    } as unknown as PrismaService;

    const whereOf = (kind: 'lease' | 'ownership'): Where | undefined =>
      (findMany.mock.calls as [[{ where: Where }]])
        .map(([args]) => args.where)
        .find((where) => (kind === 'lease' ? Boolean(where.lease) : Boolean(where.ownershipId)));

    return { service: new LateFeePostingService(prisma), createMany, findMany, whereOf };
  };

  afterEach(() => jest.restoreAllMocks());

  it("posts a lease's fee from the policy locked on it, even with Settings › Late fees off", async () => {
    const { service, createMany, whereOf } = setup({ today: '2026-07-15', rule: { isEnabled: false }, leaseBills: [leaseRent()] });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ posted: 1, skipped: 0 });
    const rows = firstCallRows(createMany);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sourceRentBillId: 'rent-1',
      residentId: 'resident-1',
      leaseId: 'lease-1',
      type: 'OTHER',
      chargeName: 'Late fee',
      billingPeriod: null,
    });
    expect((rows[0].amount as Prisma.Decimal).toString()).toBe('750');
    expect((rows[0].dueDate as Date).toISOString().slice(0, 10)).toBe('2026-07-15');
    expect(createMany).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true }));
    // Condo dues follow the organization's policy, which is off: not even queried.
    expect(whereOf('ownership')).toBeUndefined();
  });

  it('only reads leases with automatic late fees on, never deposits or parking passes', async () => {
    const { service, whereOf } = setup({ today: '2026-07-15', leaseBills: [] });
    await service.runForOrganization('org-1');

    const where = whereOf('lease')!;
    expect(where).toMatchObject({
      lease: { autoLateFeesEnabled: true },
      isDeposit: false,
      status: 'UNPAID',
      lateFeeBill: { is: null },
      type: { in: ['RENT', 'ASSOCIATION_DUES'] },
    });
    expect(where.type.in).not.toContain('PARKING_PASS');
  });

  it("keeps a lease's locked fee when the organization default is different", async () => {
    const { service, createMany } = setup({ today: '2026-07-15', rule: orgRuleOn, leaseBills: [leaseRent()] });
    await service.runForOrganization('org-1');

    expect((firstCallRows(createMany)[0].amount as Prisma.Decimal).toString()).toBe('750');
  });

  it("waits out each lease's own grace period", async () => {
    const tenDays = { ...lockedFixed, lateFeeGraceDays: 10 };
    const { service, createMany } = setup({
      today: '2026-07-15',
      leaseBills: [
        { ...leaseRent({ dueDate: new Date('2026-07-10'), lease: tenDays }), id: 'still-in-grace' },
        { ...leaseRent({ dueDate: new Date('2026-07-05'), lease: tenDays }), id: 'past-grace' },
      ],
    });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ posted: 1, skipped: 0 });
    expect(firstCallRows(createMany).map((row) => row.sourceRentBillId)).toEqual(['past-grace']);
  });

  it('with a grace of 0 charges rent due yesterday, not today', async () => {
    const none = { ...lockedFixed, lateFeeGraceDays: 0 };
    const { service, createMany, whereOf } = setup({
      today: '2026-07-15',
      leaseBills: [
        { ...leaseRent({ dueDate: new Date('2026-07-14'), lease: none }), id: 'due-yesterday' },
        { ...leaseRent({ dueDate: new Date('2026-07-15'), lease: none }), id: 'due-today' },
      ],
    });
    await service.runForOrganization('org-1');

    expect(whereOf('lease')!.dueDate.lte.toISOString().slice(0, 10)).toBe('2026-07-14');
    expect(firstCallRows(createMany).map((row) => row.sourceRentBillId)).toEqual(['due-yesterday']);
  });

  it('charges a locked percentage of the unpaid rent', async () => {
    const fivePercent: LockedPolicy = {
      ...lockedFixed,
      lateFeeBasis: LateFeeBasis.PERCENT,
      lateFeeFixedAmount: null,
      lateFeePercentRate: new Prisma.Decimal('0.05'),
    };
    const { service, createMany } = setup({ today: '2026-07-15', leaseBills: [leaseRent({ lease: fivePercent, paid: '2000' })] });
    await service.runForOrganization('org-1');

    expect((firstCallRows(createMany)[0].amount as Prisma.Decimal).toString()).toBe('500');
  });

  it('posts condo dues late fees from Settings › Late fees while it is on', async () => {
    const { service, createMany, whereOf } = setup({ today: '2026-07-15', rule: orgRuleOn, ownershipBills: [ownershipDues] });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ posted: 1, skipped: 0 });
    expect(whereOf('ownership')).toMatchObject({ ownershipId: { not: null }, isDeposit: false });
    expect(whereOf('ownership')!.dueDate.lte.toISOString().slice(0, 10)).toBe('2026-07-10');
    const [row] = firstCallRows(createMany);
    expect(row).toMatchObject({ sourceRentBillId: 'dues-1', ownershipId: 'ownership-1', leaseId: null });
    expect((row.amount as Prisma.Decimal).toString()).toBe('500');
  });

  it('posts nothing when no lease opted in and Settings › Late fees is off or missing', async () => {
    for (const rule of [{ isEnabled: false } as const, null]) {
      const { service, createMany } = setup({ today: '2026-07-15', rule });
      expect(await service.runForOrganization('org-1')).toEqual({ posted: 0, skipped: 0 });
      expect(createMany).not.toHaveBeenCalled();
      jest.restoreAllMocks();
    }
  });

  it('skips a covered rent bill and does not insert', async () => {
    const { service, createMany } = setup({ today: '2026-07-15', leaseBills: [leaseRent({ paid: '12000' })] });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ posted: 0, skipped: 1 });
    expect(createMany).not.toHaveBeenCalled();
  });

  it('counts unique-constraint collisions as skipped', async () => {
    const { service, createMany } = setup({ today: '2026-07-15', leaseBills: [leaseRent()] });
    createMany.mockResolvedValueOnce({ count: 0 });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ posted: 0, skipped: 1 });
  });
});
