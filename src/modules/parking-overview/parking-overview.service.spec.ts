import { ConflictException, NotFoundException } from '@nestjs/common';
import { ParkingSessionStatus, ParkingShiftStatus, Prisma } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ParkingOverviewView } from './dto/filter-parking-overview-sessions.dto';
import { ParkingOverviewService } from './parking-overview.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('ParkingOverviewService', () => {
  const client = {
    parkingSession: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findFirstOrThrow: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
      aggregate: jest.fn(),
      groupBy: jest.fn(),
    },
    parkingShift: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findFirstOrThrow: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
    },
    parkingPassPayment: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service = new ParkingOverviewService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
  );

  const ADMIN = 'user-admin';

  const terminal = {
    id: 'term-1',
    name: 'Basement',
    propertyId: 'prop-1',
    property: { name: 'Brickstone' },
  };

  const openSession = {
    id: 'sess-1',
    ticketCode: 'A1B2C3',
    plateNumber: 'ABC 1234',
    status: ParkingSessionStatus.OPEN,
    entryAt: new Date('2026-09-07T01:00:00Z'),
    exitAt: null,
    ratePlanName: null,
    billedMinutes: null,
    feeAmount: null,
    amountTendered: null,
    changeGiven: null,
    voidedAt: null,
    voidedReason: null,
    terminal,
    vehicleType: { id: 'veh-1', name: 'Car' },
    entryAttendant: { id: 'user-guard', name: 'Guard One' },
    exitAttendant: null,
    voidedBy: null,
  };

  const declaredShift = {
    id: 'shift-1',
    status: ParkingShiftStatus.DECLARED,
    openedAt: new Date('2026-09-07T00:00:00Z'),
    declaredAt: new Date('2026-09-07T08:00:00Z'),
    confirmedAt: null,
    expectedCash: new Prisma.Decimal('500.00'),
    declaredCash: new Prisma.Decimal('480.00'),
    note: null,
    terminal,
    attendant: { id: 'user-guard', name: 'Guard One' },
    confirmedBy: null,
  };

  beforeEach(() => jest.clearAllMocks());

  describe('getSessions', () => {
    it('reads the floor oldest first and carries the property through', async () => {
      client.parkingSession.findMany.mockResolvedValue([openSession]);

      const [session] = await service.getSessions({ propertyId: 'prop-1' });

      expect(client.parkingSession.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: ParkingSessionStatus.OPEN,
            terminal: { propertyId: 'prop-1' },
          }) as object,
          orderBy: { entryAt: 'asc' },
        }),
      );
      expect(session.propertyName).toBe('Brickstone');
      expect(session.entryAttendantName).toBe('Guard One');
    });

    it('reads the activity log newest first, including voids', async () => {
      client.parkingSession.findMany.mockResolvedValue([]);

      await service.getSessions({ view: ParkingOverviewView.ACTIVITY });

      expect(client.parkingSession.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: { in: [ParkingSessionStatus.PAID, ParkingSessionStatus.VOID] },
          }) as object,
          orderBy: { updatedAt: 'desc' },
        }),
      );
    });

    it('intersects the terminal filter with the property filter', async () => {
      client.parkingSession.findMany.mockResolvedValue([]);

      await service.getSessions({ propertyId: 'prop-1', terminalId: 'term-1' });

      expect(client.parkingSession.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            terminalId: 'term-1',
            terminal: { propertyId: 'prop-1' },
          }) as object,
        }),
      );
    });
  });

  describe('voidSession', () => {
    it('records the reason, the actor and the time on an open stay', async () => {
      client.parkingSession.findFirst.mockResolvedValue({
        id: 'sess-1',
        status: ParkingSessionStatus.OPEN,
        terminal: { propertyId: 'prop-1' },
      });
      client.parkingSession.updateMany.mockResolvedValue({ count: 1 });
      client.parkingSession.findFirstOrThrow.mockResolvedValue({
        ...openSession,
        status: ParkingSessionStatus.VOID,
        voidedAt: new Date('2026-09-07T02:00:00Z'),
        voidedReason: 'Wrong plate typed at the gate',
        voidedBy: { id: ADMIN, name: 'Admin One' },
      });

      const result = await service.voidSession(
        'sess-1',
        { reason: '  Wrong plate typed at the gate  ' },
        ADMIN,
      );

      expect(client.parkingSession.updateMany).toHaveBeenCalledWith({
        where: { id: 'sess-1', status: ParkingSessionStatus.OPEN },
        data: expect.objectContaining({
          status: ParkingSessionStatus.VOID,
          voidedReason: 'Wrong plate typed at the gate',
          voidedById: ADMIN,
        }) as object,
      });
      expect(result.voidedByName).toBe('Admin One');
      expect(result.voidedReason).toBe('Wrong plate typed at the gate');
    });

    it('refuses to reverse a collected exit', async () => {
      client.parkingSession.findFirst.mockResolvedValue({
        id: 'sess-1',
        status: ParkingSessionStatus.PAID,
        terminal: { propertyId: 'prop-1' },
      });

      await expect(service.voidSession('sess-1', { reason: 'nope' }, ADMIN)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(client.parkingSession.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a second void', async () => {
      client.parkingSession.findFirst.mockResolvedValue({
        id: 'sess-1',
        status: ParkingSessionStatus.VOID,
        terminal: { propertyId: 'prop-1' },
      });

      await expect(service.voidSession('sess-1', { reason: 'again' }, ADMIN)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('reports the race when the gate collects mid-request', async () => {
      client.parkingSession.findFirst.mockResolvedValue({
        id: 'sess-1',
        status: ParkingSessionStatus.OPEN,
        terminal: { propertyId: 'prop-1' },
      });
      client.parkingSession.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.voidSession('sess-1', { reason: 'raced' }, ADMIN)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(client.parkingSession.findFirstOrThrow).not.toHaveBeenCalled();
    });

    it('404s on a stay outside this organization', async () => {
      client.parkingSession.findFirst.mockResolvedValue(null);

      await expect(service.voidSession('sess-x', { reason: 'gone' }, ADMIN)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('getShifts', () => {
    it('queues declared shifts oldest first and surfaces the variance', async () => {
      client.parkingShift.findMany.mockResolvedValue([declaredShift]);

      const [shift] = await service.getShifts({});

      expect(client.parkingShift.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: ParkingShiftStatus.DECLARED }) as object,
          orderBy: { declaredAt: 'asc' },
        }),
      );
      expect(shift.expectedCash).toBe('500.00');
      expect(shift.declaredCash).toBe('480.00');
      expect(shift.variance).toBe('-20.00');
      expect(client.parkingSession.groupBy).not.toHaveBeenCalled();
    });

    it('prices an open shift live and leaves its variance unset', async () => {
      client.parkingShift.findMany.mockResolvedValue([
        {
          ...declaredShift,
          status: ParkingShiftStatus.OPEN,
          declaredAt: null,
          expectedCash: null,
          declaredCash: null,
        },
      ]);
      client.parkingSession.groupBy.mockResolvedValue([
        { exitShiftId: 'shift-1', _sum: { feeAmount: new Prisma.Decimal('120.00') } },
      ]);

      const [shift] = await service.getShifts({ status: ParkingShiftStatus.OPEN });

      expect(shift.expectedCash).toBe('120.00');
      expect(shift.variance).toBeNull();
    });

    it('adds the open shift cash pass payments, less their refunds, to its live expected cash', async () => {
      client.parkingShift.findMany.mockResolvedValue([
        { ...declaredShift, status: ParkingShiftStatus.OPEN, declaredAt: null, expectedCash: null, declaredCash: null },
      ]);
      client.parkingSession.groupBy.mockResolvedValue([
        { exitShiftId: 'shift-1', _sum: { feeAmount: new Prisma.Decimal('120.00') } },
      ]);
      client.parkingPassPayment.findMany.mockResolvedValueOnce([
        {
          shiftId: 'shift-1',
          amount: new Prisma.Decimal('1500.00'),
          refunds: [{ amount: new Prisma.Decimal('250.00'), createdAt: new Date('2026-09-07T02:00:00Z') }],
        },
      ]);

      const [shift] = await service.getShifts({ status: ParkingShiftStatus.OPEN });

      expect(shift.expectedCash).toBe('1370.00');
    });
  });

  describe('confirmShift', () => {
    it('stamps the admin and the time on a declared shift', async () => {
      client.parkingShift.findFirst.mockResolvedValue({
        id: 'shift-1',
        status: ParkingShiftStatus.DECLARED,
        terminal: { propertyId: 'prop-1' },
      });
      client.parkingShift.updateMany.mockResolvedValue({ count: 1 });
      client.parkingShift.findFirstOrThrow.mockResolvedValue({
        ...declaredShift,
        status: ParkingShiftStatus.CONFIRMED,
        confirmedAt: new Date('2026-09-07T09:00:00Z'),
        confirmedBy: { id: ADMIN, name: 'Admin One' },
      });

      const result = await service.confirmShift('shift-1', ADMIN);

      expect(client.parkingShift.updateMany).toHaveBeenCalledWith({
        where: { id: 'shift-1', status: ParkingShiftStatus.DECLARED },
        data: expect.objectContaining({ confirmedById: ADMIN }) as object,
      });
      expect(result.confirmedByName).toBe('Admin One');
      expect(result.expectedCash).toBe('500.00');
      expect(result.variance).toBe('-20.00');
    });

    it('refuses a shift the attendant has not declared yet', async () => {
      client.parkingShift.findFirst.mockResolvedValue({
        id: 'shift-1',
        status: ParkingShiftStatus.OPEN,
        terminal: { propertyId: 'prop-1' },
      });

      await expect(service.confirmShift('shift-1', ADMIN)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(client.parkingShift.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a second confirm', async () => {
      client.parkingShift.findFirst.mockResolvedValue({
        id: 'shift-1',
        status: ParkingShiftStatus.CONFIRMED,
        terminal: { propertyId: 'prop-1' },
      });

      await expect(service.confirmShift('shift-1', ADMIN)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('getSummary', () => {
    it('counts the floor and totals the cash taken today', async () => {
      client.parkingSession.count
        .mockResolvedValueOnce(4)
        .mockResolvedValueOnce(1);
      client.parkingShift.count
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(3);
      client.parkingSession.aggregate.mockResolvedValue({
        _count: { _all: 7 },
        _sum: { feeAmount: new Prisma.Decimal('910.50') },
      });

      const summary = await service.getSummary({ propertyId: 'prop-1' });

      expect(summary).toEqual({
        inParkCount: 4,
        openShiftCount: 2,
        shiftsPendingConfirm: 3,
        paidExitsToday: 7,
        voidsToday: 1,
        collectedToday: '910.50',
      });
    });
  });
});
