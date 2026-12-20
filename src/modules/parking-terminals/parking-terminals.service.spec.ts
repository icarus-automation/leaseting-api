import { ConflictException, NotFoundException } from '@nestjs/common';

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

  describe('deleting a terminal', () => {
    it('deletes one with no shifts or sessions', async () => {
      client.parkingTerminal.findFirst
        .mockResolvedValueOnce({ id: 'term-1', propertyId: 'prop-1' })
        .mockResolvedValueOnce(null);
      client.parkingTerminal.delete.mockResolvedValue(terminal);

      const result = await service.deleteParkingTerminal('term-1');

      expect(result.id).toBe('term-1');
      expect(client.parkingTerminal.delete).toHaveBeenCalledWith({
        where: { id: 'term-1' },
        include: expect.any(Object) as unknown,
      });
    });

    it('refuses one with recorded shifts or sessions and points to Disable', async () => {
      client.parkingTerminal.findFirst
        .mockResolvedValueOnce({ id: 'term-1', propertyId: 'prop-1' })
        .mockResolvedValueOnce({ id: 'term-1' });

      await expect(service.deleteParkingTerminal('term-1')).rejects.toThrow(
        new ConflictException('This terminal has recorded shifts or sessions. Disable it instead.'),
      );
      expect(client.parkingTerminal.findFirst).toHaveBeenLastCalledWith({
        where: { id: 'term-1', OR: [{ shifts: { some: {} } }, { sessions: { some: {} } }] },
        select: { id: true },
      });
      expect(client.parkingTerminal.delete).not.toHaveBeenCalled();
    });

    it('answers 404 for an unknown terminal', async () => {
      client.parkingTerminal.findFirst.mockResolvedValueOnce(null);

      await expect(service.deleteParkingTerminal('missing')).rejects.toBeInstanceOf(NotFoundException);
      expect(client.parkingTerminal.delete).not.toHaveBeenCalled();
    });
  });
});
