import { LateFeeBasis, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { LateFeePostingService } from './late-fee-posting.service';

jest.mock('../../core/database/tenant-context', () => ({
  withTenantContext: (prisma: unknown) => prisma,
}));

const firstCallRows = (mock: jest.Mock): Prisma.BillCreateManyInput[] =>
  (mock.mock.calls as [[{ data: Prisma.BillCreateManyInput[] }]])[0][0].data;

const enabledRule = {
  isEnabled: true,
  graceDays: 5,
  basis: LateFeeBasis.FIXED,
  fixedAmount: new Prisma.Decimal('500.00'),
  percentRate: null,
  chargeItem: { name: 'Late fee', billType: 'OTHER' },
};

const rentBill = {
  id: 'rent-1',
  residentId: 'resident-1',
  leaseId: 'lease-1',
  amount: new Prisma.Decimal('12000.00'),
  payments: [] as { amount: Prisma.Decimal }[],
};

describe('LateFeePostingService.runForOrganization', () => {
  const setup = (options: {
    today: string;
    rule: typeof enabledRule | { isEnabled: false } | null;
    candidates?: typeof rentBill[];
  }) => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(`${options.today}T04:00:00Z`));

    const createMany = jest.fn().mockImplementation(({ data }: { data: unknown[] }) => ({
      count: data.length,
    }));
    const findMany = jest.fn().mockResolvedValue(options.candidates ?? []);
    const prisma = {
      lateFeeRule: { findUnique: jest.fn().mockResolvedValue(options.rule) },
      bill: { findMany, createMany },
    } as unknown as PrismaService;

    return { service: new LateFeePostingService(prisma), createMany, findMany, prisma };
  };

  afterEach(() => jest.restoreAllMocks());

  it('posts one fee for unpaid rent that is past grace', async () => {
    const { service, createMany, findMany } = setup({
      today: '2026-07-15',
      rule: enabledRule,
      candidates: [rentBill],
    });
    const result = await service.runForOrganization('org-1');

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          type: { in: ['RENT', 'ASSOCIATION_DUES'] },
          status: 'UNPAID',
          lateFeeBill: { is: null },
          dueDate: { lte: expect.any(Date) as unknown },
        }) as unknown,
      }),
    );
    expect(result).toEqual({ posted: 1, skipped: 0 });
    // Parking pass bills never take a late fee.
    const where = (findMany.mock.calls as [[{ where: { type: { in: string[] } } }]])[0][0].where;
    expect(where.type.in).not.toContain('PARKING_PASS');
    const rows = firstCallRows(createMany);
    expect(rows).toHaveLength(1);
    expect(rows[0].sourceRentBillId).toBe('rent-1');
    expect(rows[0].residentId).toBe('resident-1');
    expect(rows[0].leaseId).toBe('lease-1');
    expect(rows[0].type).toBe('OTHER');
    expect(rows[0].chargeName).toBe('Late fee');
    expect(rows[0].billingPeriod).toBeNull();
    expect((rows[0].dueDate as Date).toISOString().slice(0, 10)).toBe('2026-07-15');
    expect((rows[0].amount as Prisma.Decimal | undefined)?.toString()).toBe('500');
    expect(createMany).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true }));
  });

  it('posts nothing when the rule is off', async () => {
    const { service, createMany, findMany } = setup({
      today: '2026-07-15',
      rule: { isEnabled: false },
    });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ posted: 0, skipped: 0 });
    expect(findMany).not.toHaveBeenCalled();
    expect(createMany).not.toHaveBeenCalled();
  });

  it('posts nothing when no rule row exists', async () => {
    const { service, createMany, findMany } = setup({ today: '2026-07-15', rule: null });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ posted: 0, skipped: 0 });
    expect(findMany).not.toHaveBeenCalled();
    expect(createMany).not.toHaveBeenCalled();
  });

  it('with grace 0 charges rent due yesterday, not today', async () => {
    const { service, findMany } = setup({
      today: '2026-07-15',
      rule: { ...enabledRule, graceDays: 0 },
      candidates: [],
    });
    await service.runForOrganization('org-1');

    const where = (findMany.mock.calls as [[{ where: { dueDate: { lte: Date } } }]])[0][0].where;
    expect(where.dueDate.lte.toISOString().slice(0, 10)).toBe('2026-07-14');
  });

  it('queries the recurring rent and association-dues charges only', async () => {
    const { service, findMany } = setup({
      today: '2026-07-15',
      rule: enabledRule,
      candidates: [],
    });
    await service.runForOrganization('org-1');

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ type: { in: ['RENT', 'ASSOCIATION_DUES'] } }) as unknown,
      }),
    );
  });

  it('skips a covered rent bill and does not insert', async () => {
    const { service, createMany } = setup({
      today: '2026-07-15',
      rule: enabledRule,
      candidates: [{ ...rentBill, payments: [{ amount: new Prisma.Decimal('12000.00') }] }],
    });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ posted: 0, skipped: 1 });
    expect(createMany).not.toHaveBeenCalled();
  });

  it('counts unique-constraint collisions as skipped', async () => {
    const { service, createMany } = setup({
      today: '2026-07-15',
      rule: enabledRule,
      candidates: [rentBill],
    });
    createMany.mockResolvedValueOnce({ count: 0 });
    const result = await service.runForOrganization('org-1');

    expect(result).toEqual({ posted: 0, skipped: 1 });
  });
});
