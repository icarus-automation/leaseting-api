import { BadRequestException } from '@nestjs/common';
import { ParkingBillingBasis, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateRatePlanDTO } from './dto/create-rate-plan.dto';
import { RatePlansService } from './rate-plans.service';

let txMock: {
  ratePlan: { update: jest.Mock; findFirstOrThrow: jest.Mock };
  ratePlanAmount: { deleteMany: jest.Mock; createMany: jest.Mock };
};
jest.mock('../../core/database/tenant-context', () => ({
  runInTenantTransaction: (_prisma: unknown, _org: unknown, fn: (tx: unknown) => unknown) => fn(txMock),
}));

describe('RatePlansService', () => {
  const client = {
    vehicleType: { findMany: jest.fn() },
    ratePlan: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  };
  const prisma = {} as PrismaService;
  const service = new RatePlansService(prisma, {
    client,
    organizationId: 'org-1',
  } as unknown as TenantPrismaService);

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
  };

  beforeEach(() => {
    jest.clearAllMocks();
    txMock = {
      ratePlan: { update: jest.fn(), findFirstOrThrow: jest.fn() },
      ratePlanAmount: { deleteMany: jest.fn(), createMany: jest.fn() },
    };
  });

  it('creates a plan with nested amounts after confirming the vehicle types exist', async () => {
    client.vehicleType.findMany.mockResolvedValue([{ id: carId }, { id: motoId }]);
    client.ratePlan.create.mockResolvedValue(createdPlan);

    const result = await service.createRatePlan(payload());

    expect(client.vehicleType.findMany).toHaveBeenCalledWith({
      where: { id: { in: [carId, motoId] } },
      select: { id: true },
    });
    expect(result.amounts.map((amount) => amount.vehicleTypeName)).toEqual(['Car', 'Motorcycle']);
    expect(result.amounts.map((amount) => amount.amount)).toEqual(['50.00', '30.00']);
    expect(result.billingBasis).toBe(ParkingBillingBasis.PER_HOUR);
    expect(result.incrementMinutes).toBe(60);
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

  it('replaces amounts atomically when updating prices', async () => {
    client.ratePlan.findFirst.mockResolvedValue({ id: 'plan-1' });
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
      where: { ratePlanId: 'plan-1', organizationId: 'org-1' },
    });
    expect(result.name).toBe('Hourly');
  });
});
