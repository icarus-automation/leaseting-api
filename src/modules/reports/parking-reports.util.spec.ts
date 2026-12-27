import { ParkingShiftStatus, PaymentMethod, Prisma } from '@prisma/client';

import {
  DeclaredShift,
  PaidExitTally,
  VoidedSession,
  buildParkingRevenueReport,
  buildParkingVoidReport,
  buildShiftCashVarianceReport,
} from './parking-reports.util';

const WINDOW = { from: '2026-09-01', to: '2026-09-30' };

const manila = (day: number, hour = 9, minute = 0): Date =>
  new Date(Date.UTC(2026, 8, day, hour - 8, minute));

interface Exit {
  day: string;
  billedMinutes: number;
  feeAmount: Prisma.Decimal;
  propertyId: string;
  propertyName: string;
  terminalId: string;
  terminalName: string;
  vehicleTypeId: string;
  vehicleTypeName: string;
  attendantId: string | null;
  attendantName: string | null;
  shiftId: string | null;
  shiftOpenedAt: Date | null;
  ratePlanName: string | null;
  ratePlanOverridden: boolean;
  paymentMethod: PaymentMethod;
  onPass: boolean;
}

/** What Postgres answers for one exit on its own: a tally of one in every breakdown. */
const exit = (overrides: Partial<Exit> = {}): PaidExitTally[] => {
  const { billedMinutes, feeAmount, paymentMethod, ratePlanOverridden, ...stay }: Exit = {
    day: '2026-09-03',
    billedMinutes: 120,
    feeAmount: new Prisma.Decimal('100.00'),
    propertyId: 'prop-1',
    propertyName: 'Brickstone',
    terminalId: 'term-1',
    terminalName: 'Basement Gate',
    vehicleTypeId: 'vt-1',
    vehicleTypeName: 'Car',
    attendantId: 'user-1',
    attendantName: 'Ana Reyes',
    shiftId: 'shift-1',
    shiftOpenedAt: manila(3, 6),
    ratePlanName: 'Hourly',
    ratePlanOverridden: false,
    paymentMethod: PaymentMethod.CASH,
    onPass: false,
    ...overrides,
  };
  const sums = {
    exits: 1,
    collected: feeAmount,
    nonCashCollected: paymentMethod === PaymentMethod.CASH ? new Prisma.Decimal(0) : feeAmount,
    billedMinutes,
    overridden: ratePlanOverridden ? 1 : 0,
  };
  const breakdowns = ['day', 'terminal', 'attendant', 'vehicle-type', 'rate-plan', 'shift'] as const;
  return breakdowns.map((breakdown) => ({ breakdown, ...stay, ...sums }));
};

const shift = (overrides: Partial<DeclaredShift> = {}): DeclaredShift => ({
  id: 'shift-1',
  status: ParkingShiftStatus.DECLARED,
  openedAt: manila(3, 6),
  declaredAt: manila(3, 14),
  confirmedAt: null,
  confirmedByName: null,
  expectedCash: new Prisma.Decimal('1000.00'),
  declaredCash: new Prisma.Decimal('1000.00'),
  receivedCash: null,
  verifyNote: null,
  nonCashCollected: new Prisma.Decimal('0'),
  note: null,
  propertyId: 'prop-1',
  propertyName: 'Brickstone',
  terminalId: 'term-1',
  terminalName: 'Basement Gate',
  attendantId: 'user-1',
  attendantName: 'Ana Reyes',
  paidExits: 8,
  ...overrides,
});

const voided = (overrides: Partial<VoidedSession> = {}): VoidedSession => ({
  id: 'session-1',
  ticketCode: 'A1B2C3',
  plateNumber: 'ABC 1234',
  entryAt: manila(3, 8),
  voidedAt: manila(3, 9),
  reason: 'Stub printed twice',
  propertyId: 'prop-1',
  propertyName: 'Brickstone',
  terminalId: 'term-1',
  terminalName: 'Basement Gate',
  vehicleTypeName: 'Car',
  entryAttendantName: 'Ana Reyes',
  voidedById: 'admin-1',
  voidedByName: 'Ben Cruz',
  ...overrides,
});

describe('parking-reports.util', () => {
  describe('buildParkingRevenueReport', () => {
    it('totals the cash, the exits and the billed minutes', () => {
      const report = buildParkingRevenueReport(
        [
          ...exit({ feeAmount: new Prisma.Decimal('60.00'), billedMinutes: 60 }),
          ...exit({ feeAmount: new Prisma.Decimal('40.50'), billedMinutes: 30 }),
        ],
        WINDOW,
      );

      expect(report.totals).toEqual({
        exits: 2,
        collected: '100.50',
        nonCashCollected: '0.00',
        billedMinutes: 90,
        averageFee: '50.25',
        averageStayMinutes: 45,
        overridden: 0,
      });
    });

    it('counts the exits charged above the best rate, by plan, and the money taken through destinations', () => {
      const report = buildParkingRevenueReport(
        [
          ...exit({ ratePlanName: 'Hourly', ratePlanOverridden: true }),
          ...exit({ ratePlanName: 'Daily', paymentMethod: PaymentMethod.ONLINE }),
          ...exit({ ratePlanName: 'Daily' }),
        ],
        WINDOW,
      );

      expect(report.totals).toMatchObject({ collected: '300.00', nonCashCollected: '100.00', overridden: 1 });
      expect(report.breakdowns['rate-plan'].map((row) => [row.label, row.overridden])).toEqual([
        ['Daily', 0],
        ['Hourly', 1],
      ]);
    });

    it('has every breakdown add back up to the same cash', () => {
      const report = buildParkingRevenueReport(
        [
          ...exit({ terminalId: 'term-1', vehicleTypeId: 'vt-1' }),
          ...exit({ terminalId: 'term-2', terminalName: 'Podium', vehicleTypeId: 'vt-2' }),
          ...exit({ attendantId: 'user-2', attendantName: 'Ben Cruz' }),
        ],
        WINDOW,
      );

      for (const rows of Object.values(report.breakdowns)) {
        const sum = rows.reduce((total, row) => total + Number(row.collected), 0);
        expect(sum.toFixed(2)).toBe(report.totals.collected);
      }
    });

    it('buckets an exit whose attendant is gone rather than dropping it', () => {
      const report = buildParkingRevenueReport(
        [...exit({ attendantId: null, attendantName: null })],
        WINDOW,
      );

      expect(report.breakdowns.attendant).toHaveLength(1);
      expect(report.breakdowns.attendant[0].label).toBe('Attendant no longer on file');
      expect(report.breakdowns.attendant[0].collected).toBe(report.totals.collected);
    });

    it('names a shift by its first exit and merges the tallies its attendants and terminals split it into', () => {
      const report = buildParkingRevenueReport(
        [
          ...exit({ attendantName: 'Ana Reyes' }),
          ...exit({ attendantId: 'user-2', attendantName: 'Ben Cruz' }),
          ...exit({ shiftId: null, shiftOpenedAt: null }),
        ],
        WINDOW,
      );

      expect(report.breakdowns.shift.map((row) => [row.key, row.sublabel, row.exits])).toEqual([
        ['shift-1', 'Ana Reyes', 2],
        ['unassigned', null, 1],
      ]);
      expect(report.breakdowns.shift[0].label).toContain('Basement Gate · ');
    });

    it('adds the terminals of a property into one property row', () => {
      const report = buildParkingRevenueReport(
        [...exit(), ...exit({ terminalId: 'term-2', terminalName: 'Podium' })],
        WINDOW,
      );

      expect(report.breakdowns.terminal).toHaveLength(2);
      expect(report.breakdowns.property).toEqual([
        expect.objectContaining({ key: 'prop-1', label: 'Brickstone', exits: 2, collected: '200.00', share: 100 }),
      ]);
    });

    it('groups by the plan name snapshotted at exit, not by the plan today', () => {
      const report = buildParkingRevenueReport(
        [
          ...exit({ ratePlanName: 'Hourly', feeAmount: new Prisma.Decimal('50.00') }),
          ...exit({ ratePlanName: 'Daily', feeAmount: new Prisma.Decimal('400.00') }),
          ...exit({ ratePlanName: null, feeAmount: new Prisma.Decimal('10.00') }),
        ],
        WINDOW,
      );

      const rows = report.breakdowns['rate-plan'];
      expect(rows.map((row) => row.label)).toEqual([
        'Daily',
        'Hourly',
        'Rate plan not recorded',
      ]);
      expect(rows.reduce((sum, row) => sum + Number(row.collected), 0).toFixed(2)).toBe(
        report.totals.collected,
      );
    });

    it('names an exit a monthly pass covered, and a lapsed one by the plan that priced it', () => {
      const report = buildParkingRevenueReport(
        [
          ...exit({ ratePlanName: null, onPass: true, feeAmount: new Prisma.Decimal('0.00') }),
          ...exit({ ratePlanName: 'Hourly', onPass: true, feeAmount: new Prisma.Decimal('50.00') }),
        ],
        WINDOW,
      );

      expect(report.breakdowns['rate-plan'].map((row) => [row.label, row.collected])).toEqual([
        ['Hourly', '50.00'],
        ['Monthly pass', '0.00'],
      ]);
    });

    it('reads the period forwards by day and by cash everywhere else', () => {
      const report = buildParkingRevenueReport(
        [
          ...exit({ day: '2026-09-09', feeAmount: new Prisma.Decimal('10.00') }),
          ...exit({ day: '2026-09-02', feeAmount: new Prisma.Decimal('500.00') }),
        ],
        WINDOW,
      );

      expect(report.breakdowns.day.map((row) => row.key)).toEqual(['2026-09-02', '2026-09-09']);
      expect(report.breakdowns['vehicle-type'][0].collected).toBe('510.00');
    });

    it('returns zeroed totals and no rows for a period with no exits', () => {
      const report = buildParkingRevenueReport([], WINDOW);

      expect(report.totals.collected).toBe('0.00');
      expect(report.totals.averageFee).toBe('0.00');
      expect(report.totals.averageStayMinutes).toBe(0);
      expect(report.breakdowns.terminal).toEqual([]);
    });
  });

  describe('buildShiftCashVarianceReport', () => {
    it('states a shortfall as a negative variance and an overage as positive', () => {
      const report = buildShiftCashVarianceReport(
        [
          shift({ id: 'short', declaredCash: new Prisma.Decimal('900.00') }),
          shift({ id: 'over', declaredCash: new Prisma.Decimal('1050.00') }),
        ],
        WINDOW,
      );

      const short = report.rows.find((row) => row.shiftId === 'short');
      const over = report.rows.find((row) => row.shiftId === 'over');
      expect(short).toMatchObject({ variance: '-100.00', state: 'short' });
      expect(over).toMatchObject({ variance: '50.00', state: 'over' });
    });

    it('keeps shortfalls and overages apart so they cannot cancel out', () => {
      const report = buildShiftCashVarianceReport(
        [
          shift({ id: 'short', declaredCash: new Prisma.Decimal('0.00') }),
          shift({ id: 'over', declaredCash: new Prisma.Decimal('2000.00') }),
        ],
        WINDOW,
      );

      expect(report.totals.variance).toBe('0.00');
      expect(report.totals.shortAmount).toBe('1000.00');
      expect(report.totals.overAmount).toBe('1000.00');
      expect(report.totals.shortCount).toBe(1);
      expect(report.totals.overCount).toBe(1);
      expect(report.totals.balancedCount).toBe(0);
    });

    it('puts the widest gap first, in either direction', () => {
      const report = buildShiftCashVarianceReport(
        [
          shift({ id: 'balanced' }),
          shift({ id: 'small', declaredCash: new Prisma.Decimal('995.00') }),
          shift({ id: 'wide', declaredCash: new Prisma.Decimal('1400.00') }),
        ],
        WINDOW,
      );

      expect(report.rows.map((row) => row.shiftId)).toEqual(['wide', 'small', 'balanced']);
    });

    it('splits the count by whether an admin has signed the till off', () => {
      const report = buildShiftCashVarianceReport(
        [
          shift({ id: 'waiting' }),
          shift({
            id: 'signed',
            status: ParkingShiftStatus.CONFIRMED,
            confirmedAt: manila(3, 15),
            confirmedByName: 'Ben Cruz',
          }),
        ],
        WINDOW,
      );

      expect(report.totals).toMatchObject({ shifts: 2, awaitingConfirm: 1, confirmed: 1 });
    });

    it('shows the counted cash against the declared amount, and the non-cash beside it', () => {
      const report = buildShiftCashVarianceReport(
        [
          shift({
            id: 'verified',
            status: ParkingShiftStatus.CONFIRMED,
            expectedCash: new Prisma.Decimal('850.00'),
            declaredCash: new Prisma.Decimal('850.00'),
            receivedCash: new Prisma.Decimal('800.00'),
            verifyNote: 'Recounted with the attendant',
            nonCashCollected: new Prisma.Decimal('300.00'),
          }),
          shift({ id: 'legacy', status: ParkingShiftStatus.CONFIRMED }),
        ],
        WINDOW,
      );

      expect(report.rows.find((row) => row.shiftId === 'verified')).toMatchObject({
        declaredCash: '850.00',
        receivedCash: '800.00',
        receivedVariance: '-50.00',
        verifyNote: 'Recounted with the attendant',
        nonCashCollected: '300.00',
        variance: '0.00',
      });
      expect(report.rows.find((row) => row.shiftId === 'legacy')).toMatchObject({
        receivedCash: null,
        receivedVariance: null,
        nonCashCollected: '0.00',
      });
    });

    it('totals expected and declared over the period', () => {
      const report = buildShiftCashVarianceReport(
        [
          shift({ id: 'a', expectedCash: new Prisma.Decimal('1200.50') }),
          shift({ id: 'b', declaredCash: new Prisma.Decimal('1000.25') }),
        ],
        WINDOW,
      );

      expect(report.totals.expected).toBe('2200.50');
      expect(report.totals.declared).toBe('2000.25');
      expect(report.totals.variance).toBe('-200.25');
    });
  });

  describe('buildParkingVoidReport', () => {
    it('keeps the reason and the actor on every row', () => {
      const report = buildParkingVoidReport([voided()], WINDOW);

      expect(report.rows[0]).toMatchObject({
        reason: 'Stub printed twice',
        voidedByName: 'Ben Cruz',
        minutesInPark: 60,
      });
    });

    it('names a deleted actor rather than leaving the row blank', () => {
      const report = buildParkingVoidReport(
        [voided({ voidedById: null, voidedByName: null })],
        WINDOW,
      );

      expect(report.rows[0].voidedByName).toBe('Account no longer on file');
    });

    it('says so when no reason was recorded', () => {
      const report = buildParkingVoidReport([voided({ reason: '   ' })], WINDOW);

      expect(report.rows[0].reason).toBe('No reason recorded');
    });

    it('counts voids per actor, most first', () => {
      const report = buildParkingVoidReport(
        [
          voided({ id: 'v1', voidedById: 'admin-1', voidedByName: 'Ben Cruz' }),
          voided({ id: 'v2', voidedById: 'admin-2', voidedByName: 'Cara Diaz' }),
          voided({ id: 'v3', voidedById: 'admin-2', voidedByName: 'Cara Diaz' }),
        ],
        WINDOW,
      );

      expect(report.byActor.map((actor) => [actor.actorName, actor.voids])).toEqual([
        ['Cara Diaz', 2],
        ['Ben Cruz', 1],
      ]);
      expect(report.byActor[0].share).toBe(66.7);
      expect(report.totals).toMatchObject({ voids: 3, actors: 2, terminals: 1 });
    });

    it('lists the most recent void first', () => {
      const report = buildParkingVoidReport(
        [
          voided({ id: 'older', voidedAt: manila(2) }),
          voided({ id: 'newer', voidedAt: manila(8) }),
        ],
        WINDOW,
      );

      expect(report.rows.map((row) => row.sessionId)).toEqual(['newer', 'older']);
    });

    it('returns zeroed totals for a period with no voids', () => {
      const report = buildParkingVoidReport([], WINDOW);

      expect(report.totals).toEqual({
        voids: 0,
        actors: 0,
        terminals: 0,
        averageMinutesInPark: 0,
      });
      expect(report.byActor).toEqual([]);
    });
  });
});
