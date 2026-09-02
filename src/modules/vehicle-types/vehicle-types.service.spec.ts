import { VehicleType } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { VehicleTypesService } from './vehicle-types.service';

describe('VehicleTypesService', () => {
  const client = {
    vehicleType: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  };
  const service = new VehicleTypesService({
    client,
    organizationId: 'org-1',
  } as unknown as TenantPrismaService);

  const type = (overrides: Partial<VehicleType> & { ratePlanAmounts?: number } = {}) => {
    const { ratePlanAmounts = 0, ...rest } = overrides;
    return {
      id: 'type-1',
      name: 'Car',
      isArchived: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      organizationId: 'org-1',
      _count: { ratePlanAmounts },
      ...rest,
    };
  };

  beforeEach(() => jest.clearAllMocks());

  it('returns live types before archived ones', async () => {
    client.vehicleType.findMany.mockResolvedValue([
      type({ id: '2', name: 'Truck', isArchived: true }),
      type({ id: '1', name: 'Motorcycle' }),
    ]);

    const result = await service.getAllVehicleTypes();

    expect(result.map((row) => row.name)).toEqual(['Motorcycle', 'Truck']);
  });

  it('counts the rate plans that price a type', async () => {
    client.vehicleType.create.mockResolvedValue(type({ ratePlanAmounts: 4 }));

    const result = await service.createVehicleType({ name: '  Car  ' });

    expect(client.vehicleType.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { organizationId: 'org-1', name: 'Car' },
      }),
    );
    expect(result.ratePlanCount).toBe(4);
  });
});
