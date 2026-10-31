import { BadRequestException } from '@nestjs/common';
import { ParkingRoundingMode } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ParkingRulesService } from './parking-rules.service';

describe('ParkingRulesService', () => {
  const client = {
    parkingRules: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    ratePlan: { findMany: jest.fn(), findFirst: jest.fn() },
  };
  const service = new ParkingRulesService({
    client,
    organizationId: 'org-1',
  } as unknown as TenantPrismaService);

  const rules = {
    id: 'rules-1',
    graceMinutes: 15,
    roundingMode: ParkingRoundingMode.CEIL,
    defaultTransientRatePlanId: 'plan-1',
    lostTicketFee: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => jest.clearAllMocks());

  it('returns the existing org row', async () => {
    client.parkingRules.findUnique.mockResolvedValue(rules);

    const result = await service.getParkingRules();

    expect(result.graceMinutes).toBe(15);
    expect(result.lostTicketFee).toBeNull();
    expect(client.parkingRules.create).not.toHaveBeenCalled();
  });

  it('creates a row with the shortest live plan as the gate default', async () => {
    client.parkingRules.findUnique.mockResolvedValue(null);
    client.ratePlan.findMany.mockResolvedValue([
      {
        id: 'monthly',
        name: 'Monthly',
        billingBasis: 'PER_DAY',
        increment: 30,
        isArchived: false,
      },
      {
        id: 'hourly',
        name: 'Hourly',
        billingBasis: 'PER_HOUR',
        increment: 1,
        isArchived: false,
      },
    ]);
    client.parkingRules.create.mockResolvedValue({
      ...rules,
      defaultTransientRatePlanId: 'hourly',
      graceMinutes: 0,
    });

    const result = await service.getParkingRules();

    expect(client.parkingRules.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-1',
        defaultTransientRatePlanId: 'hourly',
        roundingMode: ParkingRoundingMode.CEIL,
      }) as unknown,
    });
    expect(result.defaultTransientRatePlanId).toBe('hourly');
  });

  it('rejects an archived plan as the gate default', async () => {
    client.ratePlan.findFirst.mockResolvedValue({ id: 'plan-1', isArchived: true });

    await expect(
      service.updateParkingRules({
        graceMinutes: 0,
        roundingMode: ParkingRoundingMode.CEIL,
        defaultTransientRatePlanId: 'plan-1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(client.parkingRules.update).not.toHaveBeenCalled();
  });
});
