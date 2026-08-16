import { BadRequestException } from '@nestjs/common';
import { BillType, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateUtilityRunDTO } from './dto/utility-run.dto';
import { UtilityRunsService } from './utility-runs.service';

let txMock: { bill: { findMany: jest.Mock; create: jest.Mock } };
jest.mock('../../core/database/tenant-context', () => ({
  runInTenantTransaction: (_prisma: unknown, _org: unknown, fn: (tx: unknown) => unknown) => fn(txMock),
}));

interface CreatedBillData {
  amount: Prisma.Decimal;
  billingPeriod: Date;
  dueDate: Date;
  utilityDetail: Record<string, string>;
}

/** Typed view over the untyped jest mock call args. */
const firstCreatedBill = (mock: jest.Mock): CreatedBillData =>
  (mock.mock.calls as [[{ data: CreatedBillData }]])[0][0].data;

const LEASE_A = '11111111-1111-4111-8111-111111111111';
const LEASE_B = '22222222-2222-4222-8222-222222222222';
const PROPERTY = '33333333-3333-4333-8333-333333333333';

const basePayload = (): CreateUtilityRunDTO =>
  Object.assign(new CreateUtilityRunDTO(), {
    propertyId: PROPERTY,
    type: BillType.WATER,
    billingMonth: '2026-07',
    periodFrom: '2026-06-18',
    periodTo: '2026-07-18',
    adminFeeRate: 0.03,
    vatRate: 0,
    whtRate: 0,
    totalBillAmount: 27493.93,
    totalConsumption: 189,
    rows: [
      { leaseId: LEASE_A, previousReading: 668, presentReading: 804 },
      { leaseId: LEASE_B, previousReading: 752, presentReading: 800 },
    ],
  });

describe('UtilityRunsService.createRun', () => {
  const setup = (options: { existing?: { leaseId: string }[] } = {}) => {
    txMock = {
      bill: {
        findMany: jest.fn().mockResolvedValue(options.existing ?? []),
        create: jest.fn().mockResolvedValue({}),
      },
    };
    const tenantPrisma = {
      organizationId: 'org-1',
      client: {
        lease: {
          findMany: jest.fn().mockResolvedValue([
            { id: LEASE_A, dueDay: 15, unit: { unitNo: '103' }, tenant: { firstName: 'Mark', lastName: 'Bello' } },
            { id: LEASE_B, dueDay: 5, unit: { unitNo: '1A' }, tenant: { firstName: 'Felix', lastName: 'Dela Cruz' } },
          ]),
        },
      },
    } as unknown as TenantPrismaService;

    return { service: new UtilityRunsService(tenantPrisma, {} as PrismaService) };
  };

  it('derives the rate from the provider totals and creates one bill per row', async () => {
    const { service } = setup();
    const result = await service.createRun(basePayload());

    expect(result.created).toBe(2);
    expect(result.skipped).toEqual([]);
    // 27,493.93 ÷ 189 = 145.4705/cu.m; 136 consumed → 19,783.99 + 3% admin fee.
    const first = firstCreatedBill(txMock.bill.create);
    expect(first.amount.toFixed(2)).toBe('20377.51');
    expect(first.billingPeriod.toISOString().slice(0, 10)).toBe('2026-07-01');
    // LEASE_A's dueDay is 15 → due on the 15th of the billed month, like rent.
    expect(first.dueDate.toISOString().slice(0, 10)).toBe('2026-07-15');
    expect(first.utilityDetail['multiplier']).toBe('145.4705');
    expect(first.utilityDetail['adminFeeRate']).toBe('0.03');
    expect(first.utilityDetail['totalBillAmount']).toBe('27493.93');
  });

  it('rejects both rate sources at once, and neither', async () => {
    const { service } = setup();
    await expect(
      service.createRun(Object.assign(basePayload(), { ratePerUnit: 13.04 })),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.createRun(
        Object.assign(basePayload(), { totalBillAmount: undefined, totalConsumption: undefined }),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects rows that are not active leases of the property', async () => {
    const { service } = setup();
    const payload = basePayload();
    payload.rows = [{ leaseId: '44444444-4444-4444-8444-444444444444', previousReading: 1, presentReading: 2 }];
    await expect(service.createRun(payload)).rejects.toThrow(BadRequestException);
  });

  it('reports already-billed rows as skipped instead of double-billing', async () => {
    const { service } = setup({ existing: [{ leaseId: LEASE_A }] });
    const result = await service.createRun(basePayload());

    expect(result.created).toBe(1);
    expect(result.skipped).toEqual([
      { leaseId: LEASE_A, unitNo: '103', reason: 'Already billed for this month' },
    ]);
  });

  it('skips zero-consumption rows rather than creating ₱0 bills', async () => {
    const { service } = setup();
    const payload = basePayload();
    payload.rows = [{ leaseId: LEASE_A, previousReading: 668, presentReading: 668 }];
    const result = await service.createRun(payload);

    expect(result.created).toBe(0);
    expect(result.skipped[0].reason).toBe('Computed amount is zero');
  });
});
