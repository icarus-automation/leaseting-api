import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import {
  AuditAction,
  AuditTargetType,
  ParkingBillingBasis,
  ParkingRoundingMode,
  ParkingSessionStatus,
  PaymentMethod,
  Prisma,
} from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { OPEN_STAY } from './open-stay.const';
import { AuditEventsService } from '../audit-events/audit-events.service';
import { ParkingRulesService } from '../parking-rules/parking-rules.service';
import { PaymentDestinationsService } from '../payment-destinations/payment-destinations.service';
import { EXIT_PAYMENT_ERRORS } from './parking-exit-payment.util';
import { ParkingSessionsService } from './parking-sessions.service';
import { ParkingShiftsService } from './parking-shifts.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('ParkingSessionsService', () => {
  const client = {
    parkingRules: { findUnique: jest.fn() },
    vehicleType: { findFirst: jest.fn() },
    ratePlan: { findFirst: jest.fn(), findMany: jest.fn() },
    parkingPass: { findFirst: jest.fn() },
    parkingSession: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findFirstOrThrow: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    $executeRaw: jest.fn(() => Promise.resolve(1)),
    $queryRaw: jest.fn(),
    $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
  };
  const prisma = {
    ...client,
    $transaction: jest.fn(async (work: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>)) =>
      Array.isArray(work) ? Promise.all(work) : work({ ...client, $executeRaw: jest.fn() }),
    ),
  };
  const parkingRules = { getParkingRules: jest.fn() };
  const shifts = { requireOpenShift: jest.fn() };
  const destinations = { resolvePaymentMethod: jest.fn() };
  const audit = { record: jest.fn() };

  const service = new ParkingSessionsService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    parkingRules as unknown as ParkingRulesService,
    shifts as unknown as ParkingShiftsService,
    propertyScopeServiceFor(),
    destinations as unknown as PaymentDestinationsService,
    audit as unknown as AuditEventsService,
  );

  const ATTENDANT = { id: 'user-1', name: 'Rico Delgado', email: 'rico@terminal.example' };
  const ENTRY_AT = new Date('2026-09-07T02:00:00Z');

  const openSession = {
    id: 'sess-1',
    ticketCode: 'A3KD9MPQ',
    plateNumber: 'ABC 1234',
    status: ParkingSessionStatus.OPEN,
    entryAt: ENTRY_AT,
    exitAt: null,
    ratePlanId: null,
    ratePlanName: null,
    billedMinutes: null,
    feeAmount: null,
    amountTendered: null,
    changeGiven: null,
    vehicleTypeId: 'veh-1',
    entryShiftId: 'shift-1',
    exitShiftId: null,
    terminal: { id: 'term-1', name: 'Basement', propertyId: 'prop-1' },
    vehicleType: { id: 'veh-1', name: 'Car' },
    entryAttendant: { name: 'Ana Reyes' },
    exitAttendant: null,
    passId: null as string | null,
    ratePlanOverridden: false,
    paymentMethod: PaymentMethod.CASH,
    paymentDestinationId: null,
    paymentDestinationName: null,
    paymentReferenceLast4: null,
    paymentReference: null,
  };

  const PASS_ID = '0f5b2c1e-6a55-4a53-9a0e-2f7b3a1f7d11';
  const passStay = { ...openSession, passId: PASS_ID };

  /** Paid through 7 Sep 2026, Manila, with no grace days. */
  const passCover = (overrides: Record<string, unknown> = {}) => ({
    propertyId: 'prop-1',
    plateKey: 'ABC1234',
    paidUntil: new Date('2026-09-07T00:00:00Z'),
    endedAt: null,
    property: { parkingPassSettings: { graceDays: 0 } },
    ...overrides,
  });

  const hourlyPlan = {
    id: 'plan-1',
    name: 'Hourly',
    isArchived: false,
    billingBasis: ParkingBillingBasis.PER_HOUR,
    increment: 1,
    windowStartMinute: null,
    windowEndMinute: null,
    amounts: [{ vehicleTypeId: 'veh-1', amount: new Prisma.Decimal('50.00') }],
    durationTiers: [],
    overtimeAmounts: [],
  };

  const dailyPlan = {
    ...hourlyPlan,
    id: 'plan-2',
    name: 'Daily',
    billingBasis: ParkingBillingBasis.PER_DAY,
    amounts: [{ vehicleTypeId: 'veh-1', amount: new Prisma.Decimal('400.00') }],
  };

  const rules = {
    graceMinutes: 15,
    roundingMode: ParkingRoundingMode.CEIL,
    defaultTransientRatePlanId: 'plan-1',
  };

  const GCASH = { id: 'dest-1', displayName: 'GCash 0917', type: 'E_WALLET', providerName: 'GCash' };

  beforeEach(() => {
    jest.clearAllMocks();
    shifts.requireOpenShift.mockResolvedValue({ id: 'shift-1', terminalId: 'term-1', propertyId: 'prop-1' });
    client.parkingRules.findUnique.mockResolvedValue(rules);
    client.ratePlan.findMany.mockResolvedValue([hourlyPlan]);
    destinations.resolvePaymentMethod.mockResolvedValue({ method: PaymentMethod.ONLINE, destination: GCASH });
  });

  describe('entry', () => {
    it('opens a stay at the shift terminal with a printable stub code', async () => {
      client.vehicleType.findFirst.mockResolvedValue({ id: 'veh-1', isArchived: false });
      client.parkingSession.create.mockResolvedValue(openSession);

      const result = await service.openSession(
        { shiftId: 'shift-1', vehicleTypeId: 'veh-1', plateNumber: '  abc  1234 ' },
        ATTENDANT.id,
      );

      const [[{ data }]] = client.parkingSession.create.mock.calls as [[{ data: { ticketCode: string } }]];
      expect(data).toMatchObject({
        organizationId: 'org-1',
        terminalId: 'term-1',
        entryShiftId: 'shift-1',
        entryAttendantId: ATTENDANT.id,
        plateNumber: 'ABC 1234',
      });
      expect(data.ticketCode).toHaveLength(8);
      expect(result.ticketCode).toBe('A3KD9MPQ');
      expect(result.entryAttendantDisplayName).toBe('Ana Reyes');
      expect(result.exitAttendantDisplayName).toBeNull();
    });

    it('refuses a vehicle type the org has archived', async () => {
      client.vehicleType.findFirst.mockResolvedValue({ id: 'veh-1', isArchived: true });

      await expect(
        service.openSession(
          { shiftId: 'shift-1', vehicleTypeId: 'veh-1', plateNumber: 'ABC 1234' },
          ATTENDANT.id,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('re-rolls a colliding stub code instead of failing at the barrier', async () => {
      client.vehicleType.findFirst.mockResolvedValue({ id: 'veh-1', isArchived: false });
      client.parkingSession.create
        .mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError('collision', {
            code: 'P2002',
            clientVersion: 'test',
          }),
        )
        .mockResolvedValueOnce(openSession);

      await expect(
        service.openSession(
          { shiftId: 'shift-1', vehicleTypeId: 'veh-1', plateNumber: 'ABC 1234' },
          ATTENDANT.id,
        ),
      ).resolves.toMatchObject({ id: 'sess-1' });
      expect(client.parkingSession.create).toHaveBeenCalledTimes(2);
    });

    it('will not write against a shift the caller does not hold', async () => {
      shifts.requireOpenShift.mockRejectedValue(new NotFoundException('Shift not found'));

      await expect(
        service.openSession(
          { shiftId: 'shift-9', vehicleTypeId: 'veh-1', plateNumber: 'ABC 1234' },
          ATTENDANT.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(client.parkingSession.create).not.toHaveBeenCalled();
    });
  });

  describe('entry on a monthly pass', () => {
    const enter = (plateNumber = 'abc-1234') =>
      service.openSession({ shiftId: 'shift-1', vehicleTypeId: 'veh-1', plateNumber, passId: PASS_ID }, ATTENDANT.id);

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T02:00:00Z'));
      client.vehicleType.findFirst.mockResolvedValue({ id: 'veh-1', isArchived: false });
      client.parkingSession.create.mockResolvedValue(passStay);
      client.parkingPass.findFirst.mockResolvedValue(passCover());
    });
    afterEach(() => jest.useRealTimers());

    it('links the stay to the pass and returns it', async () => {
      const result = await enter();

      const [[{ data }]] = client.parkingSession.create.mock.calls as [[{ data: { passId: string } }]];
      expect(data.passId).toBe(PASS_ID);
      expect(result.passId).toBe(PASS_ID);
    });

    it('still takes an entry with no pass, without looking one up', async () => {
      client.parkingSession.create.mockResolvedValue(openSession);

      const result = await service.openSession(
        { shiftId: 'shift-1', vehicleTypeId: 'veh-1', plateNumber: 'ABC 1234' },
        ATTENDANT.id,
      );

      expect(result.passId).toBeNull();
      expect(client.parkingPass.findFirst).not.toHaveBeenCalled();
    });

    it('covers the last grace day in Manila, and not the day after', async () => {
      const graced = passCover({ property: { parkingPassSettings: { graceDays: 2 } } });
      client.parkingPass.findFirst.mockResolvedValue(graced);

      jest.setSystemTime(new Date('2026-09-09T15:59:00Z'));
      await expect(enter()).resolves.toMatchObject({ passId: PASS_ID });

      jest.setSystemTime(new Date('2026-09-09T16:00:00Z'));
      await expect(enter()).rejects.toBeInstanceOf(ConflictException);
    });

    it.each([
      ['an unknown pass', null],
      ['a pass at another property', passCover({ propertyId: 'prop-2' })],
      ['an ended pass', passCover({ endedAt: new Date('2026-09-01T00:00:00Z') })],
      ['a pass on another plate', passCover({ plateKey: 'XYZ999' })],
      ['a lapsed pass', passCover({ paidUntil: new Date('2026-09-06T00:00:00Z') })],
    ])('answers 409 and creates no stay for %s', async (_case, pass) => {
      client.parkingPass.findFirst.mockResolvedValue(pass);

      await expect(enter()).rejects.toBeInstanceOf(ConflictException);
      expect(client.parkingSession.create).not.toHaveBeenCalled();
    });
  });

  describe('finding a stay', () => {
    it('lists open stays oldest first, across terminals by default', async () => {
      client.parkingSession.findMany.mockResolvedValue([openSession]);

      await service.getSessions({});

      expect(client.parkingSession.findMany).toHaveBeenCalledWith({
        where: OPEN_STAY,
        include: expect.any(Object) as unknown,
        orderBy: { entryAt: 'asc' },
      });
    });

    // test/db/parking-plate-search.db-spec.ts covers which plates the SQL finds.
    it('searches by plate for a lost stub, with the same plate first', async () => {
      client.$queryRaw.mockResolvedValue([{ id: 'sess-1' }, { id: 'sess-2' }]);
      client.parkingSession.findMany.mockResolvedValue([
        { ...openSession, id: 'sess-2', plateNumber: 'ABC 12345' },
        openSession,
      ]);

      const found = await service.getSessions({ plate: 'abc-1234', terminalId: 'term-1' });

      expect(client.parkingSession.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            ...OPEN_STAY,
            terminalId: 'term-1',
            id: { in: ['sess-1', 'sess-2'] },
          },
        }),
      );
      expect(found.map((stay) => stay.plateNumber)).toEqual(['ABC 1234', 'ABC 12345']);
    });

    it.each(['', '   ', ' - '])('lists every open stay when the plate is "%s"', async (plate) => {
      client.parkingSession.findMany.mockResolvedValue([openSession]);

      await service.getSessions({ plate });

      expect(client.$queryRaw).not.toHaveBeenCalled();
      expect(client.parkingSession.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: OPEN_STAY }),
      );
    });

    it('resolves a scanned code through the dash and the case a stub is printed with', async () => {
      client.parkingSession.findFirst.mockResolvedValue(openSession);

      await service.getSessionByTicketCode('a3kd-9mpq');

      expect(client.parkingSession.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { ticketCode: 'A3KD9MPQ' } }),
      );
    });

    it('answers a malformed scan without running a query', async () => {
      await expect(service.getSessionByTicketCode('!!')).rejects.toBeInstanceOf(NotFoundException);
      expect(client.parkingSession.findFirst).not.toHaveBeenCalled();
    });

    it('reports a paid stub as paid rather than as a bad scan', async () => {
      client.parkingSession.findFirst.mockResolvedValue({
        ...openSession,
        status: ParkingSessionStatus.PAID,
        feeAmount: new Prisma.Decimal('100.00'),
      });

      const result = await service.getSessionByTicketCode('A3KD9MPQ');

      expect(result.status).toBe(ParkingSessionStatus.PAID);
      expect(result.feeAmount).toBe('100.00');
    });
  });

  describe('pricing', () => {
    it('quotes the best rate among the live plans, with every quote beside it', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T04:30:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.ratePlan.findMany.mockResolvedValue([dailyPlan, hourlyPlan]);

      const quote = await service.previewFee('sess-1', {});

      expect(client.ratePlan.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { isArchived: false } }),
      );
      expect(quote).toMatchObject({
        stayMinutes: 150,
        graceMinutes: 15,
        billedMinutes: 135,
        ratePlanId: 'plan-1',
        ratePlanName: 'Hourly',
        feeAmount: '150.00',
        bestRate: { ratePlanId: 'plan-1', ratePlanName: 'Hourly', feeAmount: '150.00' },
        quotes: [
          { ratePlanId: 'plan-1', ratePlanName: 'Hourly', feeAmount: '150.00' },
          { ratePlanId: 'plan-2', ratePlanName: 'Daily', feeAmount: '400.00' },
        ],
        ratePlanOverridden: false,
      });
      jest.useRealTimers();
    });

    it('quotes Daily over Hourly for a 70-hour stay, whatever the default plan says', async () => {
      jest.useFakeTimers().setSystemTime(new Date(ENTRY_AT.getTime() + 70 * 60 * 60_000));
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.ratePlan.findMany.mockResolvedValue([hourlyPlan, dailyPlan]);

      await expect(service.previewFee('sess-1', {})).resolves.toMatchObject({
        ratePlanName: 'Daily',
        feeAmount: '1200.00',
        bestRate: { ratePlanName: 'Daily', feeAmount: '1200.00' },
      });
      jest.useRealTimers();
    });

    it('reads the stay and the rates in one transaction', async () => {
      client.parkingSession.findFirst.mockResolvedValue(openSession);

      await service.previewFee('sess-1', {});

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(parkingRules.getParkingRules).not.toHaveBeenCalled();
    });

    it('creates the default rules for an organization that has none yet', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T04:30:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.parkingRules.findUnique.mockResolvedValue(null);
      parkingRules.getParkingRules.mockResolvedValue({ ...rules, graceMinutes: 0, defaultTransientRatePlanId: null });

      await expect(service.previewFee('sess-1', {})).resolves.toMatchObject({ graceMinutes: 0, feeAmount: '150.00' });
      jest.useRealTimers();
    });

    it('charges nothing for a stay inside grace', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T02:10:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(openSession);

      await expect(service.previewFee('sess-1', {})).resolves.toMatchObject({
        feeAmount: '0.00',
      });
      jest.useRealTimers();
    });

    it('prices a plan the attendant picked, and says it costs more than the best rate', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T04:30:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.ratePlan.findMany.mockResolvedValue([hourlyPlan, dailyPlan]);

      const quote = await service.previewFee('sess-1', { ratePlanId: 'plan-2' });

      expect(quote).toMatchObject({
        ratePlanId: 'plan-2',
        ratePlanName: 'Daily',
        feeAmount: '400.00',
        bestRate: { ratePlanName: 'Hourly', feeAmount: '150.00' },
        ratePlanOverridden: true,
      });
      jest.useRealTimers();
    });

    it('says which vehicle type is unpriced rather than charging zero', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T04:30:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.ratePlan.findMany.mockResolvedValue([{ ...hourlyPlan, amounts: [] }]);

      await expect(service.previewFee('sess-1', {})).rejects.toThrow('No live rate plan has a price for Car');
      jest.useRealTimers();
    });

    it('refuses an archived plan the attendant picked, by name', async () => {
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.ratePlan.findFirst.mockResolvedValue({ name: 'Weekly', isArchived: true });

      await expect(service.previewFee('sess-1', { ratePlanId: 'plan-9' })).rejects.toThrow(
        'Weekly is archived. Pick another plan.',
      );
    });

    it('refuses a picked plan with no price for the vehicle type', async () => {
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.ratePlan.findFirst.mockResolvedValue({ name: 'Trucks only', isArchived: false });

      await expect(service.previewFee('sess-1', { ratePlanId: 'plan-9' })).rejects.toThrow(
        'Trucks only cannot price this stay for Car. Pick another plan.',
      );
    });
  });

  describe('paid exit', () => {
    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T04:30:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(openSession);
    });
    afterEach(() => jest.useRealTimers());

    it('snapshots the plan and the amounts onto the stay', async () => {
      client.parkingSession.updateMany.mockResolvedValue({ count: 1 });
      client.parkingSession.findFirstOrThrow.mockResolvedValue({
        ...openSession,
        status: ParkingSessionStatus.PAID,
        exitAt: new Date('2026-09-07T04:30:00Z'),
        ratePlanId: 'plan-1',
        ratePlanName: 'Hourly',
        billedMinutes: 135,
        feeAmount: new Prisma.Decimal('150.00'),
        amountTendered: new Prisma.Decimal('200.00'),
        changeGiven: new Prisma.Decimal('50.00'),
        exitShiftId: 'shift-1',
        exitAttendant: { name: 'Rico Delgado' },
      });

      const result = await service.payExit(
        'sess-1',
        { shiftId: 'shift-1', amountTendered: 200 },
        ATTENDANT,
      );

      const [[call]] = client.parkingSession.updateMany.mock.calls as [
        [{ where: unknown; data: { feeAmount: Prisma.Decimal; changeGiven: Prisma.Decimal } }],
      ];
      expect(call.where).toEqual({ id: 'sess-1', status: ParkingSessionStatus.OPEN });
      expect(call.data).toMatchObject({
        status: ParkingSessionStatus.PAID,
        ratePlanId: 'plan-1',
        ratePlanName: 'Hourly',
        ratePlanOverridden: false,
        billedMinutes: 135,
        exitShiftId: 'shift-1',
        exitAttendantId: ATTENDANT.id,
        paymentMethod: PaymentMethod.CASH,
        paymentDestinationId: null,
        paymentDestinationName: null,
        paymentReferenceLast4: null,
        paymentReference: null,
      });
      expect(audit.record).not.toHaveBeenCalled();
      expect(call.data.feeAmount.toFixed(2)).toBe('150.00');
      expect(call.data.changeGiven.toFixed(2)).toBe('50.00');
      expect(result.changeGiven).toBe('50.00');
      expect(result.entryAttendantDisplayName).toBe('Ana Reyes');
      expect(result.exitAttendantDisplayName).toBe('Rico Delgado');
    });

    it('refuses a tender that does not cover the fee', async () => {
      await expect(
        service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 100 }, ATTENDANT),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(client.parkingSession.updateMany).not.toHaveBeenCalled();
    });

    it('collects once when two taps race the same stub', async () => {
      client.parkingSession.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 200 }, ATTENDANT),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(client.parkingSession.findFirstOrThrow).not.toHaveBeenCalled();
    });

    it('refuses to collect twice on an already paid stub', async () => {
      client.parkingSession.findFirst.mockResolvedValue({
        ...openSession,
        status: ParkingSessionStatus.PAID,
      });

      await expect(
        service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 200 }, ATTENDANT),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('will not collect onto a shift the caller does not hold', async () => {
      shifts.requireOpenShift.mockRejectedValue(new ConflictException('closed'));

      await expect(
        service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 200 }, ATTENDANT),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(client.parkingSession.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('exit on a monthly pass', () => {
    const paidData = () => {
      const [[call]] = client.parkingSession.updateMany.mock.calls as [
        [{ data: Record<string, unknown> & { feeAmount: Prisma.Decimal; changeGiven: Prisma.Decimal } }],
      ];
      return call.data;
    };

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T04:30:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(passStay);
      client.parkingSession.updateMany.mockResolvedValue({ count: 1 });
      client.parkingSession.findFirstOrThrow.mockResolvedValue(passStay);
      client.parkingPass.findFirst.mockResolvedValue(passCover());
    });
    afterEach(() => jest.useRealTimers());

    it('quotes a covered stay at zero, with no rate plan', async () => {
      await expect(service.previewFee('sess-1', {})).resolves.toMatchObject({
        stayMinutes: 150,
        billedMinutes: 0,
        graceMinutes: 0,
        ratePlanId: null,
        ratePlanName: null,
        feeAmount: '0.00',
        passId: PASS_ID,
      });
    });

    it('needs no rate plan or price, and ignores a chosen plan', async () => {
      client.ratePlan.findMany.mockResolvedValue([]);

      await expect(service.previewFee('sess-1', { ratePlanId: 'plan-2' })).resolves.toMatchObject({
        feeAmount: '0.00',
        bestRate: null,
        quotes: [],
        ratePlanOverridden: false,
      });
    });

    it('closes a covered stay as paid with a zero fee and no cash', async () => {
      await service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 0 }, ATTENDANT);

      const data = paidData();
      expect(data).toMatchObject({
        status: ParkingSessionStatus.PAID,
        ratePlanId: null,
        ratePlanName: null,
        billedMinutes: 0,
        exitShiftId: 'shift-1',
      });
      expect(data.feeAmount.toFixed(2)).toBe('0.00');
      expect(data.changeGiven.toFixed(2)).toBe('0.00');
    });

    it.each([
      ['lapsed', passCover({ paidUntil: new Date('2026-09-06T00:00:00Z') })],
      ['ended', passCover({ endedAt: new Date('2026-09-07T03:00:00Z') })],
    ])('charges the normal rate once the pass has %s, and still says it is a pass stay', async (_case, pass) => {
      client.parkingPass.findFirst.mockResolvedValue(pass);

      await expect(service.previewFee('sess-1', {})).resolves.toMatchObject({
        billedMinutes: 135,
        ratePlanName: 'Hourly',
        feeAmount: '150.00',
        passId: PASS_ID,
      });
      await expect(
        service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 0 }, ATTENDANT),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(client.parkingSession.updateMany).not.toHaveBeenCalled();

      await service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 200 }, ATTENDANT);
      expect(paidData().feeAmount.toFixed(2)).toBe('150.00');
    });

    it('reads the exit day on the Manila clock', async () => {
      // 11:59 PM on 7 Sep in Manila, then midnight.
      jest.setSystemTime(new Date('2026-09-07T15:59:00Z'));
      await expect(service.previewFee('sess-1', {})).resolves.toMatchObject({ feeAmount: '0.00' });

      jest.setSystemTime(new Date('2026-09-07T16:00:00Z'));
      await expect(service.previewFee('sess-1', {})).resolves.toMatchObject({ ratePlanName: 'Hourly' });
    });

    it('covers the exit again after a renewal', async () => {
      client.parkingPass.findFirst.mockResolvedValue(passCover({ paidUntil: new Date('2026-10-07T00:00:00Z') }));
      jest.setSystemTime(new Date('2026-09-20T04:30:00Z'));

      await expect(service.previewFee('sess-1', {})).resolves.toMatchObject({ feeAmount: '0.00' });
    });
  });

  describe('best rate at exit', () => {
    const paidData = () => {
      const [[call]] = client.parkingSession.updateMany.mock.calls as [
        [{ data: Record<string, unknown> & { feeAmount: Prisma.Decimal } }],
      ];
      return call.data;
    };

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date(ENTRY_AT.getTime() + 70 * 60 * 60_000));
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.parkingSession.updateMany.mockResolvedValue({ count: 1 });
      client.parkingSession.findFirstOrThrow.mockResolvedValue(openSession);
      client.ratePlan.findMany.mockResolvedValue([hourlyPlan, dailyPlan]);
    });
    afterEach(() => jest.useRealTimers());

    it('charges the best rate when the attendant keeps it', async () => {
      await service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 1200 }, ATTENDANT);

      expect(paidData()).toMatchObject({ ratePlanId: 'plan-2', ratePlanName: 'Daily', ratePlanOverridden: false });
      expect(paidData().feeAmount.toFixed(2)).toBe('1200.00');
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('charges the plan the attendant switched to, and records the override on the stay and in the audit log', async () => {
      await service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 3500, ratePlanId: 'plan-1' }, ATTENDANT);

      expect(paidData()).toMatchObject({ ratePlanId: 'plan-1', ratePlanName: 'Hourly', ratePlanOverridden: true });
      expect(paidData().feeAmount.toFixed(2)).toBe('3500.00');
      expect(audit.record).toHaveBeenCalledWith(expect.anything(), {
        organizationId: 'org-1',
        action: AuditAction.PARKING_RATE_OVERRIDDEN,
        actor: ATTENDANT,
        target: { type: AuditTargetType.PARKING_SESSION, id: 'sess-1', label: 'ABC 1234 · A3KD9MPQ' },
        propertyId: 'prop-1',
        before: { ratePlan: 'Daily', fee: '1200.00' },
        after: { ratePlan: 'Hourly', fee: '3500.00' },
      });
    });

    it('does not call it an override when the picked plan is the best rate', async () => {
      await service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 1200, ratePlanId: 'plan-2' }, ATTENDANT);

      expect(paidData()).toMatchObject({ ratePlanName: 'Daily', ratePlanOverridden: false });
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('never offers an archived plan: only live plans are priced', async () => {
      await service.previewFee('sess-1', {});

      expect(client.ratePlan.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { isArchived: false } }),
      );
    });
  });

  describe('non-cash exit', () => {
    const online = (overrides: Record<string, unknown> = {}) => ({
      shiftId: 'shift-1',
      amountTendered: 150,
      method: PaymentMethod.ONLINE,
      destinationId: 'dest-1',
      referenceLast4: '4821',
      ...overrides,
    });
    const paidData = () => {
      const [[call]] = client.parkingSession.updateMany.mock.calls as [
        [{ data: Record<string, unknown> & { amountTendered: Prisma.Decimal; changeGiven: Prisma.Decimal } }],
      ];
      return call.data;
    };

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T04:30:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.parkingSession.updateMany.mockResolvedValue({ count: 1 });
      client.parkingSession.findFirstOrThrow.mockResolvedValue(openSession);
    });
    afterEach(() => jest.useRealTimers());

    it('stores the destination and the reference, with no change from the drawer', async () => {
      await service.payExit('sess-1', online({ referenceLast4: 'ab12', reference: ' 9001 2345 ab12 ' }), ATTENDANT);

      expect(destinations.resolvePaymentMethod).toHaveBeenCalledWith('prop-1', {
        method: PaymentMethod.ONLINE,
        destinationId: 'dest-1',
      });
      expect(paidData()).toMatchObject({
        paymentMethod: PaymentMethod.ONLINE,
        paymentDestinationId: 'dest-1',
        paymentDestinationName: 'GCash 0917',
        paymentReferenceLast4: 'AB12',
        paymentReference: '9001 2345 ab12',
      });
      expect(paidData().amountTendered.toFixed(2)).toBe('150.00');
      expect(paidData().changeGiven.toFixed(2)).toBe('0.00');
    });

    it.each([
      ['without a destination', { destinationId: undefined }, EXIT_PAYMENT_ERRORS.destinationRequired],
      ['without the last 4 digits', { referenceLast4: undefined }, EXIT_PAYMENT_ERRORS.last4Required],
      ['with 3 digits', { referenceLast4: '482' }, EXIT_PAYMENT_ERRORS.last4Shape],
      ['with 5 digits', { referenceLast4: '48210' }, EXIT_PAYMENT_ERRORS.last4Shape],
      ['with a reference that ends otherwise', { reference: '900123459999' }, EXIT_PAYMENT_ERRORS.referenceMismatch],
    ])('cannot complete %s', async (_case, overrides, message) => {
      await expect(service.payExit('sess-1', online(overrides), ATTENDANT)).rejects.toThrow(message);
      expect(client.parkingSession.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a destination the shift property does not offer', async () => {
      destinations.resolvePaymentMethod.mockRejectedValue(new BadRequestException('not enabled'));

      await expect(service.payExit('sess-1', online(), ATTENDANT)).rejects.toBeInstanceOf(BadRequestException);
      expect(client.parkingSession.updateMany).not.toHaveBeenCalled();
    });

    it('refuses an amount other than the fee, and nothing to collect', async () => {
      await expect(service.payExit('sess-1', online({ amountTendered: 100 }), ATTENDANT)).rejects.toThrow(
        'The fee is now 150.00',
      );
      await expect(service.payExit('sess-1', online({ amountTendered: 200 }), ATTENDANT)).rejects.toThrow(
        'The fee is now 150.00',
      );
      jest.setSystemTime(new Date('2026-09-07T02:10:00Z'));
      await expect(service.payExit('sess-1', online({ amountTendered: 0 }), ATTENDANT)).rejects.toThrow(
        EXIT_PAYMENT_ERRORS.nothingToCollect,
      );
      expect(client.parkingSession.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a cash exit that carries a destination or reference', async () => {
      await expect(
        service.payExit('sess-1', { shiftId: 'shift-1', amountTendered: 200, referenceLast4: '4821' }, ATTENDANT),
      ).rejects.toThrow(EXIT_PAYMENT_ERRORS.cashTakesNoDetails);
      expect(destinations.resolvePaymentMethod).not.toHaveBeenCalled();
    });
  });
});
