import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  AuditAction,
  AuditTargetType,
  ParkingSessionStatus,
  ParkingShiftStatus,
  PaymentMethod,
  Prisma,
} from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { OPEN_STAY } from '../parking-operations/open-stay.const';
import { AuditEventsService } from '../audit-events/audit-events.service';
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
    paymentDestination: { findMany: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ ...client, $executeRaw: jest.fn() })),
  };
  const audit = { record: jest.fn() };
  const service = new ParkingOverviewService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
    audit as unknown as AuditEventsService,
  );

  const ADMIN = { id: 'user-admin', name: 'Admin One', email: 'admin@example.com' };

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
    receivedCash: null as Prisma.Decimal | null,
    verifyNote: null as string | null,
    terminal,
    attendant: { id: 'user-guard', name: 'Guard One' },
    confirmedBy: null as { id: string; name: string } | null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    client.parkingSession.groupBy.mockResolvedValue([]);
    client.paymentDestination.findMany.mockResolvedValue([]);
  });

  describe('getSessions', () => {
    it('reads the floor oldest first and carries the property through', async () => {
      client.parkingSession.findMany.mockResolvedValue([openSession]);

      const [session] = await service.getSessions({ propertyId: 'prop-1' });

      expect(client.parkingSession.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            ...OPEN_STAY,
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
        voidedBy: { id: ADMIN.id, name: 'Admin One' },
      });

      const result = await service.voidSession(
        'sess-1',
        { reason: '  Wrong plate typed at the gate  ' },
        ADMIN.id,
      );

      expect(client.parkingSession.updateMany).toHaveBeenCalledWith({
        where: { id: 'sess-1', status: ParkingSessionStatus.OPEN },
        data: expect.objectContaining({
          status: ParkingSessionStatus.VOID,
          voidedReason: 'Wrong plate typed at the gate',
          voidedById: ADMIN.id,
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

      await expect(service.voidSession('sess-1', { reason: 'nope' }, ADMIN.id)).rejects.toBeInstanceOf(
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

      await expect(service.voidSession('sess-1', { reason: 'again' }, ADMIN.id)).rejects.toBeInstanceOf(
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

      await expect(service.voidSession('sess-1', { reason: 'raced' }, ADMIN.id)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(client.parkingSession.findFirstOrThrow).not.toHaveBeenCalled();
    });

    it('404s on a stay outside this organization', async () => {
      client.parkingSession.findFirst.mockResolvedValue(null);

      await expect(service.voidSession('sess-x', { reason: 'gone' }, ADMIN.id)).rejects.toBeInstanceOf(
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
      // A declared shift keeps its snapshot: the only grouping is its non-cash exits, never live cash.
      expect(client.parkingSession.groupBy).toHaveBeenCalledTimes(1);
      expect(client.parkingSession.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ paymentMethod: PaymentMethod.ONLINE }) as object }),
      );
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

  describe('verifyShift', () => {
    const declared850 = {
      ...declaredShift,
      expectedCash: new Prisma.Decimal('850.00'),
      declaredCash: new Prisma.Decimal('850.00'),
    };
    const verified = (receivedCash: string, verifyNote: string | null = null) => ({
      ...declared850,
      status: ParkingShiftStatus.CONFIRMED,
      confirmedAt: new Date('2026-09-07T09:00:00Z'),
      confirmedBy: { id: ADMIN.id, name: ADMIN.name },
      receivedCash: new Prisma.Decimal(receivedCash),
      verifyNote,
    });

    it('records 800 received on a declared 850 as a variance of -50, leaving expected and declared as they were', async () => {
      client.parkingShift.findFirst.mockResolvedValue(declared850);
      client.parkingShift.updateMany.mockResolvedValue({ count: 1 });
      client.parkingShift.findFirstOrThrow.mockResolvedValue(verified('800.00'));

      const result = await service.verifyShift('shift-1', { receivedCash: 800 }, ADMIN);

      const [[update]] = client.parkingShift.updateMany.mock.calls as [
        [{ where: unknown; data: Record<string, unknown> & { receivedCash: Prisma.Decimal } }],
      ];
      expect(update.where).toEqual({ id: 'shift-1', status: ParkingShiftStatus.DECLARED });
      expect(update.data).toMatchObject({
        status: ParkingShiftStatus.CONFIRMED,
        confirmedById: ADMIN.id,
        verifyNote: null,
      });
      expect(update.data.receivedCash.toFixed(2)).toBe('800.00');
      expect(update.data).not.toHaveProperty('declaredCash');
      expect(update.data).not.toHaveProperty('expectedCash');
      expect(result).toMatchObject({
        status: ParkingShiftStatus.CONFIRMED,
        expectedCash: '850.00',
        declaredCash: '850.00',
        receivedCash: '800.00',
        receivedVariance: '-50.00',
        confirmedByName: 'Admin One',
      });
      expect(audit.record).toHaveBeenCalledWith(expect.anything(), {
        organizationId: 'org-1',
        action: AuditAction.PARKING_SHIFT_VERIFIED,
        actor: ADMIN,
        target: { type: AuditTargetType.PARKING_SHIFT, id: 'shift-1', label: 'Basement · Guard One' },
        propertyId: 'prop-1',
        after: { expected: '850.00', declared: '850.00', received: '800.00', variance: '-50.00' },
      });
    });

    it('keeps an optional note with the verification, apart from the attendant note', async () => {
      client.parkingShift.findFirst.mockResolvedValue({ ...declared850, note: 'Two coins short' });
      client.parkingShift.updateMany.mockResolvedValue({ count: 1 });
      client.parkingShift.findFirstOrThrow.mockResolvedValue({
        ...verified('800.00', 'Counted twice'),
        note: 'Two coins short',
      });

      const result = await service.verifyShift('shift-1', { receivedCash: 800, note: '  Counted twice ' }, ADMIN);

      expect(client.parkingShift.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ verifyNote: 'Counted twice' }) as object }),
      );
      expect(result).toMatchObject({ note: 'Two coins short', verifyNote: 'Counted twice' });
    });

    it('reports a matching count as a zero variance', async () => {
      client.parkingShift.findFirst.mockResolvedValue(declared850);
      client.parkingShift.updateMany.mockResolvedValue({ count: 1 });
      client.parkingShift.findFirstOrThrow.mockResolvedValue(verified('850.00'));

      await expect(service.verifyShift('shift-1', { receivedCash: 850 }, ADMIN)).resolves.toMatchObject({
        receivedVariance: '0.00',
      });
    });

    it('refuses a shift the attendant has not declared yet', async () => {
      client.parkingShift.findFirst.mockResolvedValue({ ...declaredShift, status: ParkingShiftStatus.OPEN });

      await expect(service.verifyShift('shift-1', { receivedCash: 0 }, ADMIN)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(client.parkingShift.updateMany).not.toHaveBeenCalled();
    });

    it('treats a verified shift as final', async () => {
      client.parkingShift.findFirst.mockResolvedValue(verified('800.00'));

      await expect(service.verifyShift('shift-1', { receivedCash: 850 }, ADMIN)).rejects.toThrow(
        'This shift was already verified. A verified shift is final.',
      );
      expect(client.parkingShift.updateMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('verifies once when two supervisors race', async () => {
      client.parkingShift.findFirst.mockResolvedValue(declared850);
      client.parkingShift.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.verifyShift('shift-1', { receivedCash: 800 }, ADMIN)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('reads a shift confirmed before verification existed as having no variance', async () => {
      client.parkingShift.findMany.mockResolvedValue([
        { ...declaredShift, status: ParkingShiftStatus.CONFIRMED, confirmedAt: new Date('2026-09-07T09:00:00Z') },
      ]);

      const [shift] = await service.getShifts({ status: ParkingShiftStatus.CONFIRMED });

      expect(shift).toMatchObject({ receivedCash: null, receivedVariance: null, nonCashTotal: '0.00', nonCash: [] });
    });

    it('lists a declared shift with its non-cash exits by destination, outside expected cash', async () => {
      client.parkingShift.findMany.mockResolvedValue([declaredShift]);
      client.parkingSession.groupBy.mockResolvedValue([
        { exitShiftId: 'shift-1', paymentDestinationId: 'gcash', _sum: { feeAmount: new Prisma.Decimal('300.00') }, _count: { _all: 2 } },
      ]);
      client.paymentDestination.findMany.mockResolvedValue([{ id: 'gcash', displayName: 'GCash 0917' }]);

      const [shift] = await service.getShifts({});

      expect(shift).toMatchObject({
        expectedCash: '500.00',
        nonCashTotal: '300.00',
        nonCash: [{ destinationName: 'GCash 0917', exits: 2, amount: '300.00' }],
      });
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
