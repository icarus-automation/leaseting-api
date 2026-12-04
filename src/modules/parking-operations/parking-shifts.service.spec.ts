import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ParkingShiftStatus, PaymentMethod, Prisma } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { PaymentDestinationsService } from '../payment-destinations/payment-destinations.service';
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
    parkingSession: { count: jest.fn(), aggregate: jest.fn(), groupBy: jest.fn() },
    parkingPassPayment: { findMany: jest.fn() },
    paymentDestination: { findMany: jest.fn() },
  };
  const destinations = { getEffectiveDestinations: jest.fn() };
  const service = new ParkingShiftsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
    destinations as unknown as PaymentDestinationsService,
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

  beforeEach(() => {
    jest.clearAllMocks();
    client.parkingPassPayment.findMany.mockResolvedValue([]);
    client.parkingSession.groupBy.mockResolvedValue([]);
    client.paymentDestination.findMany.mockResolvedValue([]);
  });

  const passPayment = (amount: string, refunds: { amount: string; createdAt: string }[] = []) => ({
    shiftId: 'shift-1',
    amount: new Prisma.Decimal(amount),
    refunds: refunds.map((refund) => ({
      amount: new Prisma.Decimal(refund.amount),
      createdAt: new Date(refund.createdAt),
    })),
  });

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
    expect(client.parkingSession.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { exitShiftId: { in: ['shift-1'] }, status: 'PAID', paymentMethod: PaymentMethod.CASH },
      }),
    );
  });

  it('keeps non-cash exits out of the drawer and lists them by destination', async () => {
    client.parkingShift.findFirst.mockResolvedValue(shift);
    client.parkingSession.count.mockResolvedValue(3);
    client.parkingSession.aggregate.mockResolvedValue({
      _count: { _all: 3 },
      _sum: { feeAmount: new Prisma.Decimal('100.00') },
    });
    client.parkingSession.groupBy.mockResolvedValue([
      { exitShiftId: 'shift-1', paymentDestinationId: 'gcash', _sum: { feeAmount: new Prisma.Decimal('250.00') }, _count: { _all: 2 } },
    ]);
    client.paymentDestination.findMany.mockResolvedValue([{ id: 'gcash', displayName: 'GCash 0917' }]);

    const summary = await service.getShiftSummary('shift-1', ATTENDANT);

    expect(summary).toMatchObject({
      expectedCash: '100.00',
      gateCash: '100.00',
      nonCashTotal: '250.00',
      nonCash: [{ destinationId: 'gcash', destinationName: 'GCash 0917', exits: 2, amount: '250.00' }],
    });
    expect(client.parkingSession.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { exitShiftId: { in: ['shift-1'] }, status: 'PAID', paymentMethod: PaymentMethod.ONLINE },
      }),
    );
  });

  it("lists the open shift property's enabled destinations for a non-cash exit", async () => {
    client.parkingShift.findFirst.mockResolvedValue(shift);
    destinations.getEffectiveDestinations.mockResolvedValue([
      { id: 'gcash', displayName: 'GCash 0917', type: 'E_WALLET', providerName: 'GCash', accountNumber: '0917' },
    ]);

    await expect(service.getPaymentDestinations('shift-1', ATTENDANT)).resolves.toEqual([
      { id: 'gcash', displayName: 'GCash 0917', type: 'E_WALLET', providerName: 'GCash' },
    ]);
    expect(destinations.getEffectiveDestinations).toHaveBeenCalledWith('prop-1');
  });

  it('lists no destinations for a closed shift', async () => {
    client.parkingShift.findFirst.mockResolvedValue({ ...shift, status: ParkingShiftStatus.DECLARED });

    await expect(service.getPaymentDestinations('shift-1', ATTENDANT)).rejects.toBeInstanceOf(ConflictException);
    expect(destinations.getEffectiveDestinations).not.toHaveBeenCalled();
  });

  it('adds cash pass payments on the shift, less their refunds, to the gate fees', async () => {
    client.parkingShift.findFirst.mockResolvedValue(shift);
    client.parkingSession.count.mockResolvedValue(9);
    client.parkingSession.aggregate.mockResolvedValue({
      _count: { _all: 4 },
      _sum: { feeAmount: new Prisma.Decimal('320.50') },
    });
    client.parkingPassPayment.findMany.mockResolvedValue([
      passPayment('1500.00', [{ amount: '500.00', createdAt: '2026-09-07T03:00:00Z' }]),
      passPayment('800.00'),
    ]);

    const summary = await service.getShiftSummary('shift-1', ATTENDANT);

    expect(summary).toMatchObject({
      gateCash: '320.50',
      passCash: '2300.00',
      passRefunds: '500.00',
      expectedCash: '2120.50',
    });
    // Only cash taken on this shift counts; GCash and bank payments never reach the drawer.
    expect(client.parkingPassPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { shiftId: { in: ['shift-1'] }, method: 'CASH' } }),
    );
  });

  it('snapshots pass cash at the declaration and ignores refunds made after it', async () => {
    const declaredAt = new Date('2026-09-07T10:00:00Z');
    client.parkingShift.findFirst.mockResolvedValue({
      ...shift,
      status: ParkingShiftStatus.DECLARED,
      declaredAt,
      expectedCash: new Prisma.Decimal('1820.50'),
    });
    client.parkingSession.count.mockResolvedValue(9);
    client.parkingSession.aggregate.mockResolvedValue({
      _count: { _all: 4 },
      _sum: { feeAmount: new Prisma.Decimal('320.50') },
    });
    client.parkingPassPayment.findMany.mockResolvedValue([
      passPayment('1500.00', [{ amount: '200.00', createdAt: '2026-09-07T11:00:00Z' }]),
    ]);

    const summary = await service.getShiftSummary('shift-1', ATTENDANT);

    expect(summary).toMatchObject({ expectedCash: '1820.50', passCash: '1500.00', passRefunds: '0.00' });
  });

  it('declares gate fees plus cash pass payments, less refunds, as the expected cash', async () => {
    client.parkingShift.findFirst.mockResolvedValue(shift);
    client.parkingSession.aggregate.mockResolvedValue({ _sum: { feeAmount: new Prisma.Decimal('320.50') } });
    client.parkingPassPayment.findMany.mockResolvedValue([
      passPayment('1500.00', [{ amount: '500.00', createdAt: '2026-09-07T03:00:00Z' }]),
    ]);
    client.parkingShift.updateMany.mockResolvedValue({ count: 1 });
    client.parkingShift.findFirstOrThrow.mockResolvedValue({ ...shift, status: ParkingShiftStatus.DECLARED });

    await service.declareShift('shift-1', { declaredCash: 1320.5 }, ATTENDANT);

    expect(client.parkingShift.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ expectedCash: new Prisma.Decimal('1320.50') }) as unknown,
      }),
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
