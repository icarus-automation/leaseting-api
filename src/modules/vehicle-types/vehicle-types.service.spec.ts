import { ConflictException } from '@nestjs/common';
import { Prisma, VehicleType } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { OPEN_STAY } from '../parking-operations/open-stay.const';
import { VehicleTypesService } from './vehicle-types.service';

type Usage = {
  ratePlanAmounts: number;
  ratePlanDurationTierAmounts: number;
  ratePlanOvertimeAmounts: number;
  parkingPasses: number;
  parkingPassPrices: number;
};

const UNUSED: Usage = {
  ratePlanAmounts: 0,
  ratePlanDurationTierAmounts: 0,
  ratePlanOvertimeAmounts: 0,
  parkingPasses: 0,
  parkingPassPrices: 0,
};

describe('VehicleTypesService', () => {
  const client = {
    vehicleType: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    parkingSession: { count: jest.fn() },
  };
  const service = new VehicleTypesService({
    client,
    organizationId: 'org-1',
  } as unknown as TenantPrismaService);

  const type = (overrides: Partial<VehicleType> & { usage?: Partial<Usage> } = {}) => {
    const { usage = {}, ...rest } = overrides;
    return {
      id: 'type-1',
      name: 'Car',
      isArchived: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      organizationId: 'org-1',
      _count: { ...UNUSED, ...usage },
      ...rest,
    };
  };

  /** Answers the list with `rows`, and the question which types a stay names with `withStays`. */
  const stored = (rows: ReturnType<typeof type>[], withStays: string[] = []) =>
    client.vehicleType.findMany.mockImplementation(({ where }: { where?: { parkingSessions?: unknown } } = {}) =>
      Promise.resolve(where?.parkingSessions ? withStays.map((id) => ({ id })) : rows),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    stored([]);
  });

  it('returns live types before archived ones', async () => {
    stored([type({ id: '2', name: 'Truck', isArchived: true }), type({ id: '1', name: 'Motorcycle' })]);

    const result = await service.getAllVehicleTypes();

    expect(result.map((row) => row.name)).toEqual(['Motorcycle', 'Truck']);
  });

  it('counts the rate plans that price a type', async () => {
    client.vehicleType.create.mockResolvedValue(type({ usage: { ratePlanAmounts: 4 } }));

    const result = await service.createVehicleType({ name: '  Car  ' });

    expect(client.vehicleType.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { organizationId: 'org-1', name: 'Car' },
      }),
    );
    expect(result.ratePlanCount).toBe(4);
  });

  it('is deletable only while no stay, pass, or stored price names it', async () => {
    const usages: Partial<Usage>[] = [
      {},
      { ratePlanAmounts: 1 },
      { ratePlanDurationTierAmounts: 1 },
      { ratePlanOvertimeAmounts: 1 },
      { parkingPasses: 1 },
      { parkingPassPrices: 1 },
      {},
    ];
    // Only a stay names the last one.
    stored(
      usages.map((usage, index) => type({ id: String(index), usage })),
      ['6'],
    );

    const result = await service.getAllVehicleTypes();

    expect(result.map((row) => row.deletable)).toEqual([true, false, false, false, false, false, false]);
  });

  it('asks whether a stay names a type, and never counts the stays', async () => {
    await service.getAllVehicleTypes();

    expect(client.vehicleType.findMany).toHaveBeenCalledWith({
      where: { parkingSessions: { some: {} } },
      select: { id: true },
    });
    expect(JSON.stringify(client.vehicleType.findMany.mock.calls)).not.toContain('"parkingSessions":true');
  });

  it('keeps a renamed type undeletable while a stay names it', async () => {
    client.vehicleType.findFirst.mockResolvedValue(type());
    client.vehicleType.update.mockResolvedValue(type({ name: 'Sedan' }));
    stored([], ['type-1']);

    await expect(service.updateVehicleType('type-1', { name: 'Sedan' })).resolves.toMatchObject({ deletable: false });
  });

  describe('archiving', () => {
    it('refuses while a vehicle of the type is still parked', async () => {
      client.vehicleType.findFirst.mockResolvedValue(type({ name: 'Truck' }));
      client.parkingSession.count.mockResolvedValue(2);

      await expect(service.archiveVehicleType('type-1')).rejects.toThrow(
        '2 vehicles are still parked as Truck. Archive it after they exit.',
      );
      expect(client.parkingSession.count).toHaveBeenCalledWith({
        where: { vehicleTypeId: 'type-1', ...OPEN_STAY },
      });
      expect(client.vehicleType.update).not.toHaveBeenCalled();
    });

    it('archives once the lot holds none, keeping its stored prices', async () => {
      client.vehicleType.findFirst.mockResolvedValue(type({ usage: { ratePlanAmounts: 2 } }));
      client.parkingSession.count.mockResolvedValue(0);
      client.vehicleType.update.mockResolvedValue(type({ isArchived: true, usage: { ratePlanAmounts: 2 } }));

      const archived = await service.archiveVehicleType('type-1');

      expect(client.vehicleType.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'type-1' }, data: { isArchived: true } }),
      );
      expect(archived).toMatchObject({ isArchived: true, ratePlanCount: 2, deletable: false });
    });
  });

  describe('deleting for good', () => {
    it('deletes a type nothing has used', async () => {
      client.vehicleType.findFirst.mockResolvedValue(type());

      await expect(service.deleteVehicleType('type-1')).resolves.toEqual({ id: 'type-1' });
      expect(client.vehicleType.delete).toHaveBeenCalledWith({ where: { id: 'type-1' } });
    });

    it('refuses a used type and offers archiving instead', async () => {
      client.vehicleType.findFirst.mockResolvedValue(type({ name: 'Truck' }));
      stored([], ['type-1']);

      await expect(service.deleteVehicleType('type-1')).rejects.toThrow(
        'Truck has been used by parking stays, passes, or prices, so it can only be archived.',
      );
      expect(client.vehicleType.delete).not.toHaveBeenCalled();
    });

    it('refuses when a reference lands between the check and the delete', async () => {
      client.vehicleType.findFirst.mockResolvedValue(type());
      client.vehicleType.delete.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Foreign key constraint failed', {
          code: 'P2003',
          clientVersion: 'test',
        }),
      );

      await expect(service.deleteVehicleType('type-1')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
