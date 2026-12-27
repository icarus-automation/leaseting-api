import { BadRequestException, ConflictException } from '@nestjs/common';
import { AuditAction, ParkingBillingBasis, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateRatePlanDTO } from './dto/create-rate-plan.dto';
import { RatePlansService } from './rate-plans.service';

let txMock: {
  ratePlan: { update: jest.Mock; findFirstOrThrow: jest.Mock; create: jest.Mock; delete: jest.Mock };
  ratePlanDurationTierAmount: { findMany: jest.Mock };
  ratePlanAmount: { deleteMany: jest.Mock; createMany: jest.Mock };
  ratePlanDurationTier: { deleteMany: jest.Mock; create: jest.Mock };
  ratePlanOvertimeAmount: { deleteMany: jest.Mock; createMany: jest.Mock };
};
jest.mock('../../core/database/tenant-context', () => ({
  runInTenantTransaction: (_prisma: unknown, _org: unknown, fn: (tx: unknown) => unknown) => fn(txMock),
}));

describe('RatePlansService', () => {
  const client = {
    vehicleType: { findMany: jest.fn() },
    ratePlan: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    parkingRules: { count: jest.fn() },
  };
  const prisma = {} as PrismaService;
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new RatePlansService(prisma, {
    client,
    organizationId: 'org-1',
  } as unknown as TenantPrismaService, audit as never);

  const carId = '11111111-1111-4111-8111-111111111111';
  const motoId = '22222222-2222-4222-8222-222222222222';

  const payload = (): CreateRatePlanDTO =>
    Object.assign(new CreateRatePlanDTO(), {
      name: 'Hourly',
      billingBasis: ParkingBillingBasis.PER_HOUR,
      increment: 1,
      amounts: [
        { vehicleTypeId: carId, amount: 50 },
        { vehicleTypeId: motoId, amount: 30 },
      ],
    });

  const createdPlan = {
    id: 'plan-1',
    name: 'Hourly',
    billingBasis: ParkingBillingBasis.PER_HOUR,
    increment: 1,
    windowStartMinute: null,
    windowEndMinute: null,
    isArchived: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    amounts: [
      {
        amount: new Prisma.Decimal(30),
        vehicleType: { id: motoId, name: 'Motorcycle', isArchived: false },
      },
      {
        amount: new Prisma.Decimal(50),
        vehicleType: { id: carId, name: 'Car', isArchived: false },
      },
    ],
    durationTiers: [],
    overtimeAmounts: [],
    _count: { defaultForParkingRules: 0 },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    // No plan has priced a stay, unless a test says otherwise.
    client.ratePlan.findMany.mockResolvedValue([]);
    txMock = {
      ratePlan: {
        update: client.ratePlan.update,
        findFirstOrThrow: jest.fn(),
        create: client.ratePlan.create,
        delete: jest.fn(),
      },
      ratePlanDurationTierAmount: { findMany: jest.fn().mockResolvedValue([]) },
      ratePlanAmount: { deleteMany: jest.fn(), createMany: jest.fn() },
      ratePlanDurationTier: { deleteMany: jest.fn(), create: jest.fn() },
      ratePlanOvertimeAmount: { deleteMany: jest.fn(), createMany: jest.fn() },
    };
  });

  it('creates a plan with nested amounts after confirming the vehicle types exist', async () => {
    client.vehicleType.findMany.mockResolvedValue([{ id: carId }, { id: motoId }]);
    client.ratePlan.create.mockResolvedValue(createdPlan);

    const result = await service.createRatePlan(payload());

    expect(client.vehicleType.findMany).toHaveBeenCalledWith({
      where: { id: { in: [carId, motoId] } },
      select: { id: true, name: true, isArchived: true },
    });
    expect(result.amounts.map((amount) => amount.vehicleTypeName)).toEqual(['Car', 'Motorcycle']);
    expect(result.amounts.map((amount) => amount.amount)).toEqual(['50.00', '30.00']);
    expect(result.billingBasis).toBe(ParkingBillingBasis.PER_HOUR);
    expect(result.incrementMinutes).toBe(60);
    expect(result.durationTiers).toEqual([]);
    expect(result.windowStartMinute).toBeNull();
  });

  it('creates a mall-style plan with an opening band', async () => {
    client.vehicleType.findMany.mockResolvedValue([{ id: carId }]);
    client.ratePlan.create.mockResolvedValue({
      ...createdPlan,
      name: 'Mall',
      amounts: [
        {
          amount: new Prisma.Decimal(10),
          vehicleType: { id: carId, name: 'Car', isArchived: false },
        },
      ],
      durationTiers: [
        {
          incrementCount: 3,
          amounts: [
            {
              amount: new Prisma.Decimal(50),
              vehicleType: { id: carId, name: 'Car', isArchived: false },
            },
          ],
        },
      ],
    });

    const body = Object.assign(new CreateRatePlanDTO(), {
      name: 'Mall',
      billingBasis: ParkingBillingBasis.PER_HOUR,
      increment: 1,
      amounts: [{ vehicleTypeId: carId, amount: 10 }],
      durationTiers: [{ incrementCount: 3, amounts: [{ vehicleTypeId: carId, amount: 50 }] }],
    });

    const result = await service.createRatePlan(body);

    expect(result.durationTiers[0]?.incrementCount).toBe(3);
    expect(result.durationTiers[0]?.amounts[0]?.amount).toBe('50.00');
    expect(result.amounts[0]?.amount).toBe('10.00');
  });

  it('creates an overnight plan with a midnight-spanning window', async () => {
    client.vehicleType.findMany.mockResolvedValue([{ id: carId }]);
    client.ratePlan.create.mockResolvedValue({
      ...createdPlan,
      name: 'Overnight',
      windowStartMinute: 18 * 60,
      windowEndMinute: 6 * 60,
      amounts: [
        {
          amount: new Prisma.Decimal(150),
          vehicleType: { id: carId, name: 'Car', isArchived: false },
        },
      ],
      overtimeAmounts: [
        {
          amount: new Prisma.Decimal(20),
          vehicleType: { id: carId, name: 'Car', isArchived: false },
        },
      ],
    });

    const body = Object.assign(new CreateRatePlanDTO(), {
      name: 'Overnight',
      billingBasis: ParkingBillingBasis.PER_HOUR,
      increment: 1,
      amounts: [{ vehicleTypeId: carId, amount: 150 }],
      windowStartMinute: 18 * 60,
      windowEndMinute: 6 * 60,
      overtimeAmounts: [{ vehicleTypeId: carId, amount: 20 }],
    });

    const result = await service.createRatePlan(body);

    expect(result.windowStartMinute).toBe(1080);
    expect(result.windowEndMinute).toBe(360);
    expect(result.overtimeAmounts[0]?.amount).toBe('20.00');
  });

  it('rejects a window without overtime prices', async () => {
    const body = payload();
    body.windowStartMinute = 18 * 60;
    body.windowEndMinute = 6 * 60;

    await expect(service.createRatePlan(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(client.ratePlan.create).not.toHaveBeenCalled();
  });

  it('rejects a plan that prices the same vehicle type twice', async () => {
    const body = payload();
    body.amounts = [
      { vehicleTypeId: carId, amount: 50 },
      { vehicleTypeId: carId, amount: 40 },
    ];

    await expect(service.createRatePlan(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(client.vehicleType.findMany).not.toHaveBeenCalled();
  });

  it('rejects a plan that prices a vehicle type from another org', async () => {
    client.vehicleType.findMany.mockResolvedValue([{ id: carId }]);

    await expect(service.createRatePlan(payload())).rejects.toBeInstanceOf(BadRequestException);
    expect(client.ratePlan.create).not.toHaveBeenCalled();
  });

  it('replaces the live types\' amounts atomically, keeping an archived type\'s stored prices', async () => {
    client.ratePlan.findFirst.mockResolvedValue({
      id: 'plan-1',
      windowStartMinute: null,
      windowEndMinute: null,
      _count: { overtimeAmounts: 0 },
    });
    client.vehicleType.findMany.mockResolvedValue([{ id: carId }, { id: motoId }]);
    txMock.ratePlan.update.mockResolvedValue({});
    txMock.ratePlanAmount.deleteMany.mockResolvedValue({ count: 2 });
    txMock.ratePlanAmount.createMany.mockResolvedValue({ count: 2 });
    txMock.ratePlan.findFirstOrThrow.mockResolvedValue(createdPlan);

    const result = await service.updateRatePlan('plan-1', {
      amounts: [
        { vehicleTypeId: carId, amount: 50 },
        { vehicleTypeId: motoId, amount: 30 },
      ],
    });

    expect(txMock.ratePlanAmount.deleteMany).toHaveBeenCalledWith({
      where: { ratePlanId: 'plan-1', organizationId: 'org-1', vehicleType: { isArchived: false } },
    });
    expect(result.name).toBe('Hourly');
    expect(result.deletable).toBe(true);
  });

  describe('archived vehicle types', () => {
    const truckId = '33333333-3333-4333-8333-333333333333';
    const header = (overrides: Record<string, unknown> = {}) => ({
      id: 'plan-1',
      name: 'Hourly',
      windowStartMinute: null,
      windowEndMinute: null,
      _count: { overtimeAmounts: 0 },
      ...overrides,
    });

    beforeEach(() => {
      txMock.ratePlan.findFirstOrThrow.mockResolvedValue(createdPlan);
      client.vehicleType.findMany.mockResolvedValue([{ id: carId, name: 'Car', isArchived: false }]);
    });

    it('refuses to price one, on a new plan or an edit', async () => {
      client.vehicleType.findMany.mockResolvedValue([
        { id: carId, name: 'Car', isArchived: false },
        { id: truckId, name: 'Truck', isArchived: true },
      ]);
      const body = Object.assign(payload(), {
        amounts: [
          { vehicleTypeId: carId, amount: 50 },
          { vehicleTypeId: truckId, amount: 80 },
        ],
      });

      await expect(service.createRatePlan(body)).rejects.toThrow(
        'Truck is archived. Restore it in Vehicle types to set a price.',
      );
      expect(client.ratePlan.create).not.toHaveBeenCalled();
    });

    it("carries an archived type's opening-band price onto the band of the same length", async () => {
      client.ratePlan.findFirst.mockResolvedValue(header());
      txMock.ratePlanDurationTierAmount.findMany.mockResolvedValue([
        { vehicleTypeId: truckId, amount: new Prisma.Decimal(100), durationTier: { incrementCount: 3, sortOrder: 0 } },
      ]);

      await service.updateRatePlan('plan-1', {
        durationTiers: [
          { incrementCount: 5, amounts: [{ vehicleTypeId: carId, amount: 90 }] },
          { incrementCount: 3, amounts: [{ vehicleTypeId: carId, amount: 60 }] },
        ],
      });

      const created = txMock.ratePlanDurationTier.create.mock.calls.map(
        ([{ data }]: [{ data: { incrementCount: number; amounts: { create: { vehicleTypeId: string }[] } } }]) => ({
          incrementCount: data.incrementCount,
          types: data.amounts.create.map((amount) => amount.vehicleTypeId),
        }),
      );
      expect(created).toEqual([
        { incrementCount: 5, types: [carId] },
        { incrementCount: 3, types: [carId, truckId] },
      ]);
    });

    it("keeps an archived type's overtime price while the window stays, and clears it with the window", async () => {
      client.ratePlan.findFirst.mockResolvedValue(
        header({ windowStartMinute: 18 * 60, windowEndMinute: 6 * 60, _count: { overtimeAmounts: 1 } }),
      );

      await service.updateRatePlan('plan-1', { overtimeAmounts: [{ vehicleTypeId: carId, amount: 20 }] });
      expect(txMock.ratePlanOvertimeAmount.deleteMany).toHaveBeenLastCalledWith({
        where: { ratePlanId: 'plan-1', organizationId: 'org-1', vehicleType: { isArchived: false } },
      });

      await service.updateRatePlan('plan-1', { windowStartMinute: null, windowEndMinute: null });
      expect(txMock.ratePlanOvertimeAmount.deleteMany).toHaveBeenLastCalledWith({
        where: { ratePlanId: 'plan-1', organizationId: 'org-1' },
      });
    });
  });

  describe('archiving', () => {
    beforeEach(() => {
      client.ratePlan.findFirst.mockResolvedValue({
        id: 'plan-1',
        name: 'Hourly',
        windowStartMinute: null,
        windowEndMinute: null,
        _count: { overtimeAmounts: 0 },
      });
      txMock.ratePlan.update.mockResolvedValue({ ...createdPlan, isArchived: true });
    });

    it('refuses the plan the gate prices exits with, so exits keep a live plan', async () => {
      client.parkingRules.count.mockResolvedValue(1);

      await expect(service.archiveRatePlan('plan-1')).rejects.toThrow(
        new ConflictException('Hourly is the default plan at the gate. Choose another default in Parking rules first.'),
      );
      expect(client.parkingRules.count).toHaveBeenCalledWith({ where: { defaultTransientRatePlanId: 'plan-1' } });
      expect(txMock.ratePlan.update).not.toHaveBeenCalled();
    });

    it('archives any other plan, and restores without the check', async () => {
      client.parkingRules.count.mockResolvedValue(0);
      await expect(service.archiveRatePlan('plan-1')).resolves.toMatchObject({ isArchived: true });

      client.parkingRules.count.mockClear();
      txMock.ratePlan.update.mockResolvedValue(createdPlan);
      await service.restoreRatePlan('plan-1');
      expect(client.parkingRules.count).not.toHaveBeenCalled();
    });
  });

  describe('deleting for good', () => {
    const plan = (count: { defaultForParkingRules: number }) => ({
      id: 'plan-1',
      name: 'Hourly',
      isArchived: true,
      _count: count,
    });

    it('deletes a plan no stay used, and records it', async () => {
      client.ratePlan.findFirst.mockResolvedValue(plan({ defaultForParkingRules: 0 }));

      await expect(service.deleteRatePlan('plan-1')).resolves.toEqual({ id: 'plan-1' });
      expect(txMock.ratePlan.delete).toHaveBeenCalledWith({ where: { id: 'plan-1' } });
      expect(audit.record).toHaveBeenCalledWith(
        txMock,
        expect.objectContaining({
          action: AuditAction.RATE_PLAN_DELETED,
          before: { status: 'Archived' },
          after: { status: 'Deleted' },
        }),
      );
    });

    it('refuses a plan that priced a stay, or the gate default, and offers archiving', async () => {
      client.ratePlan.findFirst.mockResolvedValue(plan({ defaultForParkingRules: 0 }));
      client.ratePlan.findMany.mockResolvedValue([{ id: 'plan-1' }]);
      await expect(service.deleteRatePlan('plan-1')).rejects.toThrow(
        'Hourly has priced parking stays, so it can only be archived.',
      );

      client.ratePlan.findMany.mockResolvedValue([]);
      client.ratePlan.findFirst.mockResolvedValue(plan({ defaultForParkingRules: 1 }));
      await expect(service.deleteRatePlan('plan-1')).rejects.toBeInstanceOf(ConflictException);
      expect(txMock.ratePlan.delete).not.toHaveBeenCalled();
    });

    it('says a plan that priced a stay is not deletable, and never counts the stays', async () => {
      const spare = { ...createdPlan, id: 'plan-2', name: 'Spare' };
      client.ratePlan.findMany.mockImplementation(({ where }: { where?: { parkingSessions?: unknown } } = {}) =>
        Promise.resolve(where?.parkingSessions ? [{ id: 'plan-1' }] : [createdPlan, spare]),
      );

      const plans = await service.getAllRatePlans();

      expect(Object.fromEntries(plans.map((row) => [row.name, row.deletable]))).toEqual({ Hourly: false, Spare: true });
      expect(client.ratePlan.findMany).toHaveBeenCalledWith({
        where: { parkingSessions: { some: {} } },
        select: { id: true },
      });
      expect(JSON.stringify(client.ratePlan.findMany.mock.calls)).not.toContain('"parkingSessions":true');
    });
  });
});
