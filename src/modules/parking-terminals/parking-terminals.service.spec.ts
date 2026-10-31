import { NotFoundException } from '@nestjs/common';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ParkingTerminalsService } from './parking-terminals.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('ParkingTerminalsService', () => {
  const client = {
    parkingTerminal: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    property: { findFirst: jest.fn() },
  };
  const service = new ParkingTerminalsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
  );

  const terminal = {
    id: 'term-1',
    name: 'Basement',
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    property: { id: 'prop-1', name: 'Brickstone', isArchived: false },
  };

  beforeEach(() => jest.clearAllMocks());

  it('creates a terminal bound to an active property', async () => {
    client.property.findFirst.mockResolvedValue({ id: 'prop-1' });
    client.parkingTerminal.create.mockResolvedValue(terminal);

    const result = await service.createParkingTerminal({
      name: '  Basement  ',
      propertyId: 'prop-1',
    });

    expect(client.parkingTerminal.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-1',
        name: 'Basement',
        propertyId: 'prop-1',
        isActive: true,
      }) as unknown,
      include: expect.any(Object) as unknown,
    });
    expect(result.propertyName).toBe('Brickstone');
  });

  it('rejects a missing or archived property', async () => {
    client.property.findFirst.mockResolvedValue(null);

    await expect(
      service.createParkingTerminal({ name: 'Basement', propertyId: 'missing' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(client.parkingTerminal.create).not.toHaveBeenCalled();
  });

  it('filters the list by property when asked', async () => {
    client.parkingTerminal.findMany.mockResolvedValue([terminal]);

    await service.getAllParkingTerminals({ propertyId: 'prop-1' });

    expect(client.parkingTerminal.findMany).toHaveBeenCalledWith({
      where: { propertyId: 'prop-1' },
      include: expect.any(Object) as unknown,
    });
  });
});
