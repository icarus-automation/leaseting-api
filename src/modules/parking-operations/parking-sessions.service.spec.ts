import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import {
  ParkingBillingBasis,
  ParkingRoundingMode,
  ParkingSessionStatus,
  Prisma,
} from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ParkingRulesService } from '../parking-rules/parking-rules.service';
import { ParkingSessionsService } from './parking-sessions.service';
import { ParkingShiftsService } from './parking-shifts.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('ParkingSessionsService', () => {
  const client = {
    vehicleType: { findFirst: jest.fn() },
    ratePlan: { findFirst: jest.fn() },
    parkingPass: { findFirst: jest.fn() },
    parkingSession: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findFirstOrThrow: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const parkingRules = { getParkingRules: jest.fn() };
  const shifts = { requireOpenShift: jest.fn() };

  const service = new ParkingSessionsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    parkingRules as unknown as ParkingRulesService,
    shifts as unknown as ParkingShiftsService,
    propertyScopeServiceFor(),
  );

  const ATTENDANT = 'user-1';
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
    terminal: { id: 'term-1', name: 'Basement' },
    vehicleType: { id: 'veh-1', name: 'Car' },
    entryAttendant: { name: 'Ana Reyes' },
    exitAttendant: null,
    passId: null as string | null,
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

  const rules = {
    graceMinutes: 15,
    roundingMode: ParkingRoundingMode.CEIL,
    defaultTransientRatePlanId: 'plan-1',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    shifts.requireOpenShift.mockResolvedValue({ id: 'shift-1', terminalId: 'term-1', propertyId: 'prop-1' });
    parkingRules.getParkingRules.mockResolvedValue(rules);
    client.ratePlan.findFirst.mockResolvedValue(hourlyPlan);
  });

  describe('entry', () => {
    it('opens a stay at the shift terminal with a printable stub code', async () => {
      client.vehicleType.findFirst.mockResolvedValue({ id: 'veh-1', isArchived: false });
      client.parkingSession.create.mockResolvedValue(openSession);

      const result = await service.openSession(
        { shiftId: 'shift-1', vehicleTypeId: 'veh-1', plateNumber: '  abc  1234 ' },
        ATTENDANT,
      );

      const [[{ data }]] = client.parkingSession.create.mock.calls as [[{ data: { ticketCode: string } }]];
      expect(data).toMatchObject({
        organizationId: 'org-1',
        terminalId: 'term-1',
        entryShiftId: 'shift-1',
        entryAttendantId: ATTENDANT,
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
          ATTENDANT,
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
          ATTENDANT,
        ),
      ).resolves.toMatchObject({ id: 'sess-1' });
      expect(client.parkingSession.create).toHaveBeenCalledTimes(2);
    });

    it('will not write against a shift the caller does not hold', async () => {
      shifts.requireOpenShift.mockRejectedValue(new NotFoundException('Shift not found'));

      await expect(
        service.openSession(
          { shiftId: 'shift-9', vehicleTypeId: 'veh-1', plateNumber: 'ABC 1234' },
          ATTENDANT,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(client.parkingSession.create).not.toHaveBeenCalled();
    });
  });

  describe('entry on a monthly pass', () => {
    const enter = (plateNumber = 'abc-1234') =>
      service.openSession({ shiftId: 'shift-1', vehicleTypeId: 'veh-1', plateNumber, passId: PASS_ID }, ATTENDANT);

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
        ATTENDANT,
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
        where: { status: ParkingSessionStatus.OPEN },
        include: expect.any(Object) as unknown,
        orderBy: { entryAt: 'asc' },
      });
    });

    it('searches by partial plate for a lost stub', async () => {
      client.parkingSession.findMany.mockResolvedValue([]);

      await service.getSessions({ plate: '1234', terminalId: 'term-1' });

      expect(client.parkingSession.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: ParkingSessionStatus.OPEN,
            terminalId: 'term-1',
            plateNumber: { contains: '1234', mode: 'insensitive' },
          },
        }),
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
    it('quotes a stay against the org default plan', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T04:30:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(openSession);

      const quote = await service.previewFee('sess-1', {});

      expect(quote).toMatchObject({
        stayMinutes: 150,
        graceMinutes: 15,
        billedMinutes: 135,
        ratePlanName: 'Hourly',
        feeAmount: '150.00',
      });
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

    it('prices against an explicitly chosen plan when one is passed', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T04:30:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.ratePlan.findFirst.mockResolvedValue({
        ...hourlyPlan,
        id: 'plan-2',
        name: 'Daily',
        billingBasis: ParkingBillingBasis.PER_DAY,
        amounts: [{ vehicleTypeId: 'veh-1', amount: new Prisma.Decimal('400.00') }],
      });

      const quote = await service.previewFee('sess-1', { ratePlanId: 'plan-2' });

      expect(client.ratePlan.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'plan-2' } }),
      );
      expect(quote).toMatchObject({ ratePlanName: 'Daily', feeAmount: '400.00' });
      jest.useRealTimers();
    });

    it('says which vehicle type is unpriced rather than charging zero', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-07T04:30:00Z'));
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.ratePlan.findFirst.mockResolvedValue({ ...hourlyPlan, amounts: [] });

      await expect(service.previewFee('sess-1', {})).rejects.toBeInstanceOf(BadRequestException);
      jest.useRealTimers();
    });

    it('refuses to price when the org has set no default plan', async () => {
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      parkingRules.getParkingRules.mockResolvedValue({
        ...rules,
        defaultTransientRatePlanId: null,
      });

      await expect(service.previewFee('sess-1', {})).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses an archived plan', async () => {
      client.parkingSession.findFirst.mockResolvedValue(openSession);
      client.ratePlan.findFirst.mockResolvedValue({ ...hourlyPlan, isArchived: true });

      await expect(service.previewFee('sess-1', {})).rejects.toBeInstanceOf(BadRequestException);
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
        billedMinutes: 135,
        exitShiftId: 'shift-1',
        exitAttendantId: ATTENDANT,
      });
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
      parkingRules.getParkingRules.mockResolvedValue({ ...rules, defaultTransientRatePlanId: null });

      await expect(service.previewFee('sess-1', { ratePlanId: 'plan-2' })).resolves.toMatchObject({
        feeAmount: '0.00',
      });
      expect(client.ratePlan.findFirst).not.toHaveBeenCalled();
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
});
