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

  type UsageWhere = { shifts?: unknown; sessions?: unknown };
  /** Answers the list with `rows`, and which terminals have shifts or sessions with those ids. */
  const stored = (rows: (typeof terminal)[], shifts: string[] = [], sessions: string[] = []) =>
    client.parkingTerminal.findMany.mockImplementation(({ where }: { where: UsageWhere }) => {
      if (where.shifts) return Promise.resolve(shifts.map((id) => ({ id })));
      if (where.sessions) return Promise.resolve(sessions.map((id) => ({ id })));
      return Promise.resolve(rows);
    });

  beforeEach(() => {
    jest.clearAllMocks();
    stored([]);
  });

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
    stored([terminal]);

    await service.getAllParkingTerminals({ propertyId: 'prop-1' });

    expect(client.parkingTerminal.findMany).toHaveBeenCalledWith({
      where: { propertyId: 'prop-1' },
      include: expect.any(Object) as unknown,
    });
  });

  it('reports history for a terminal with shifts or sessions, and none for an empty one', async () => {
    stored(
      [
        { ...terminal, id: 'empty', name: 'A' },
        { ...terminal, id: 'shifts', name: 'B' },
        { ...terminal, id: 'sessions', name: 'C' },
      ],
      ['shifts'],
      ['sessions'],
    );

    const result = await service.getAllParkingTerminals({});

    // Existence, never a count, and one relation per read: a count or an OR reads every stay.
    for (const relation of ['shifts', 'sessions']) {
      expect(client.parkingTerminal.findMany).toHaveBeenCalledWith({
        where: { [relation]: { some: {} } },
        select: { id: true },
      });
    }
    expect(JSON.stringify(client.parkingTerminal.findMany.mock.calls)).not.toMatch(/_count|"OR"/);
    expect(result.map(({ id, hasHistory }) => [id, hasHistory])).toEqual([
      ['empty', false],
      ['shifts', true],
      ['sessions', true],
    ]);
  });

  it('keeps reporting history after a terminal is disabled', async () => {
    client.parkingTerminal.findFirst.mockResolvedValueOnce({ id: 'term-1', propertyId: 'prop-1' });
    client.parkingTerminal.update.mockResolvedValue({ ...terminal, isActive: false });
    stored([], ['term-1'], ['term-1']);

    const result = await service.updateParkingTerminal('term-1', { isActive: false });

    expect(result).toMatchObject({ isActive: false, hasHistory: true });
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
