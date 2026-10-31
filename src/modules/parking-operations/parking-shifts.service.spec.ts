import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ParkingShiftStatus, Prisma } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ParkingShiftsService } from './parking-shifts.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('ParkingShiftsService', () => {
  const client = {
    parkingTerminal: { findFirst: jest.fn() },
    parkingShift: {
      findFirst: jest.fn(),
      findFirstOrThrow: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    parkingSession: { count: jest.fn(), aggregate: jest.fn() },
  };
  const service = new ParkingShiftsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
  );

  const ATTENDANT = 'user-1';

  const shift = {
    id: 'shift-1',
    status: ParkingShiftStatus.OPEN,
    openedAt: new Date('2026-09-07T00:00:00Z'),
    declaredAt: null,
    confirmedAt: null,
    expectedCash: null,
    declaredCash: null,
    note: null,
    attendantId: ATTENDANT,
    terminalId: 'term-1',
    terminal: { id: 'term-1', name: 'Basement', property: { id: 'prop-1', name: 'Brickstone' } },
    attendant: { id: ATTENDANT, name: 'Guard One' },
  };

  beforeEach(() => jest.clearAllMocks());

  it('opens a shift on an active terminal', async () => {
    client.parkingTerminal.findFirst.mockResolvedValue({ id: 'term-1', isActive: true });
    client.parkingShift.findFirst.mockResolvedValue(null);
    client.parkingShift.create.mockResolvedValue(shift);

    const result = await service.openShift({ terminalId: 'term-1' }, ATTENDANT);

    expect(client.parkingShift.create).toHaveBeenCalledWith({
      data: { organizationId: 'org-1', terminalId: 'term-1', attendantId: ATTENDANT },
      include: expect.any(Object) as unknown,
    });
    expect(result.propertyName).toBe('Brickstone');
    expect(result.status).toBe(ParkingShiftStatus.OPEN);
  });

  it('refuses a disabled terminal', async () => {
    client.parkingTerminal.findFirst.mockResolvedValue({ id: 'term-1', isActive: false });

    await expect(service.openShift({ terminalId: 'term-1' }, ATTENDANT)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(client.parkingShift.create).not.toHaveBeenCalled();
  });

  it('hands the same shift back when the handheld restarts mid-shift', async () => {
    client.parkingTerminal.findFirst.mockResolvedValue({ id: 'term-1', isActive: true });
    client.parkingShift.findFirst.mockResolvedValue(shift);

    const result = await service.openShift({ terminalId: 'term-1' }, ATTENDANT);

    expect(result.id).toBe('shift-1');
    expect(client.parkingShift.create).not.toHaveBeenCalled();
  });

  it('refuses a terminal another attendant already holds', async () => {
    client.parkingTerminal.findFirst.mockResolvedValue({ id: 'term-1', isActive: true });
    client.parkingShift.findFirst.mockResolvedValue({ ...shift, attendantId: 'user-2' });

    await expect(service.openShift({ terminalId: 'term-1' }, ATTENDANT)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('sums only collected exits into expected cash', async () => {
    client.parkingShift.findFirst.mockResolvedValue(shift);
    client.parkingSession.count.mockResolvedValue(9);
    client.parkingSession.aggregate.mockResolvedValue({
      _count: { _all: 4 },
      _sum: { feeAmount: new Prisma.Decimal('320.50') },
    });

    const summary = await service.getShiftSummary('shift-1', ATTENDANT);

    expect(summary).toMatchObject({ entryCount: 9, paidExitCount: 4, expectedCash: '320.50' });
    expect(client.parkingSession.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { exitShiftId: 'shift-1', status: 'PAID' } }),
    );
  });

  it('reports zero expected cash on a shift that collected nothing', async () => {
    client.parkingShift.findFirst.mockResolvedValue(shift);
    client.parkingSession.count.mockResolvedValue(0);
    client.parkingSession.aggregate.mockResolvedValue({
      _count: { _all: 0 },
      _sum: { feeAmount: null },
    });

    await expect(service.getShiftSummary('shift-1', ATTENDANT)).resolves.toMatchObject({
      expectedCash: '0.00',
    });
  });

  it('snapshots expected cash next to the declared count', async () => {
    client.parkingShift.findFirst.mockResolvedValue(shift);
    client.parkingSession.aggregate.mockResolvedValue({
      _sum: { feeAmount: new Prisma.Decimal('320.50') },
    });
    client.parkingShift.updateMany.mockResolvedValue({ count: 1 });
    client.parkingShift.findFirstOrThrow.mockResolvedValue({
      ...shift,
      status: ParkingShiftStatus.DECLARED,
      declaredAt: new Date(),
      expectedCash: new Prisma.Decimal('320.50'),
      declaredCash: new Prisma.Decimal('300.00'),
    });

    const result = await service.declareShift(
      'shift-1',
      { declaredCash: 300, note: '  short by 20  ' },
      ATTENDANT,
    );

    expect(client.parkingShift.updateMany).toHaveBeenCalledWith({
      where: { id: 'shift-1', status: ParkingShiftStatus.OPEN },
      data: expect.objectContaining({
        status: ParkingShiftStatus.DECLARED,
        note: 'short by 20',
      }) as unknown,
    });
    expect(result.expectedCash).toBe('320.50');
    expect(result.declaredCash).toBe('300.00');
  });

  it('does not let a second tap overwrite a declaration', async () => {
    client.parkingShift.findFirst.mockResolvedValue(shift);
    client.parkingSession.aggregate.mockResolvedValue({ _sum: { feeAmount: null } });
    client.parkingShift.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.declareShift('shift-1', { declaredCash: 300 }, ATTENDANT),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses to declare a shift that is already closed', async () => {
    client.parkingShift.findFirst.mockResolvedValue({
      ...shift,
      status: ParkingShiftStatus.DECLARED,
    });

    await expect(
      service.declareShift('shift-1', { declaredCash: 300 }, ATTENDANT),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(client.parkingShift.updateMany).not.toHaveBeenCalled();
  });

  it("treats another attendant's shift as missing", async () => {
    client.parkingShift.findFirst.mockResolvedValue({ ...shift, attendantId: 'user-2' });

    await expect(service.getShiftSummary('shift-1', ATTENDANT)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('reports no current shift rather than failing after sign-in', async () => {
    client.parkingShift.findFirst.mockResolvedValue(null);

    await expect(service.getCurrentShift(ATTENDANT)).resolves.toBeNull();
  });

  it('refuses writes against a closed shift', async () => {
    client.parkingShift.findFirst.mockResolvedValue({
      ...shift,
      status: ParkingShiftStatus.DECLARED,
    });

    await expect(service.requireOpenShift('shift-1', ATTENDANT)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
