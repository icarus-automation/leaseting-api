import {
  ParkingBillingBasis,
  ParkingRoundingMode,
  ParkingSessionStatus,
  ParkingShiftStatus,
  Prisma,
} from '@prisma/client';

import { ParkingFeePlan, computeParkingFee } from '../../common/utils/parking-fee.util';
import { ensureParkingFloor } from '../../../prisma/seeds/parking-floor';
import { Tx } from '../../../prisma/seeds/support';

const NOW = new Date('2026-09-08T04:00:00.000Z'); // noon in Manila

describe('parking floor production seed', () => {
  it('keeps one open shift per terminal and serializes transaction queries', async () => {
    const fixture = createFloorFixture();

    await expect(ensureParkingFloor(fixture.tx, 'org-1', NOW)).resolves.toBeUndefined();

    expect(fixture.maxConcurrentTerminalCreates()).toBe(1);
    expect(
      fixture.shiftCreates.filter(({ status }) => status === ParkingShiftStatus.OPEN),
    ).toHaveLength(1);
  });

  it('lays down two months of trading rather than a single day', async () => {
    const fixture = createFloorFixture();
    await ensureParkingFloor(fixture.tx, 'org-1', NOW);

    const days = new Set(
      fixture.shiftCreates.map(({ openedAt }) => manilaDay(openedAt)),
    );
    expect(days.size).toBeGreaterThan(35);
    expect(fixture.sessions.length).toBeGreaterThan(200);

    // Some days the gate does not trade at all, which is the empty state every
    // report has to survive.
    expect(days.size).toBeLessThan(60);
  });

  it('hands every till its own attendant in rotation and every void an actor', async () => {
    const fixture = createFloorFixture();
    await ensureParkingFloor(fixture.tx, 'org-1', NOW);

    expect(new Set(fixture.shiftCreates.map((shift) => shift.attendantId)).size).toBe(3);

    const voids = fixture.sessions.filter((row) => row.status === ParkingSessionStatus.VOID);
    expect(voids.length).toBeGreaterThan(0);
    for (const row of voids) {
      expect(row.voidedById).toBeTruthy();
      expect(row.voidedReason).toBeTruthy();
      // A void only ever strikes an open stay, so it was never priced.
      expect(row.exitAt).toBeNull();
      expect(row.feeAmount).toBeNull();
    }
  });

  it('declares a till at what it actually collected, plus what the guard was out by', async () => {
    const fixture = createFloorFixture();
    await ensureParkingFloor(fixture.tx, 'org-1', NOW);

    const collected = new Map<string, Prisma.Decimal>();
    for (const row of fixture.sessions) {
      if (!row.exitShiftId || !row.feeAmount) continue;
      collected.set(
        row.exitShiftId,
        (collected.get(row.exitShiftId) ?? new Prisma.Decimal(0)).plus(row.feeAmount),
      );
    }

    const closed = fixture.shiftCreates.filter(
      (shift) => shift.status !== ParkingShiftStatus.OPEN,
    );
    expect(closed.length).toBeGreaterThan(0);

    for (const shift of closed) {
      const expected = collected.get(shift.id) ?? new Prisma.Decimal(0);
      expect(shift.expectedCash?.toFixed(2)).toBe(expected.toFixed(2));
    }

    // Some tills balanced and some did not, in both directions.
    const variances = closed.map((shift) =>
      Number(shift.declaredCash ?? 0) - Number(shift.expectedCash ?? 0),
    );
    expect(variances.some((value) => value === 0)).toBe(true);
    expect(variances.some((value) => value < 0)).toBe(true);
    expect(variances.some((value) => value > 0)).toBe(true);
  });

  it('leaves the live till unpriced and vehicles on the floor', async () => {
    const fixture = createFloorFixture();
    await ensureParkingFloor(fixture.tx, 'org-1', NOW);

    const live = fixture.shiftCreates.find(
      (shift) => shift.status === ParkingShiftStatus.OPEN,
    );
    expect(live?.expectedCash ?? null).toBeNull();
    expect(live?.declaredCash ?? null).toBeNull();

    const inPark = fixture.sessions.filter(
      (row) => row.status === ParkingSessionStatus.OPEN,
    );
    expect(inPark.length).toBeGreaterThan(0);
  });

  it('queues the most recent tills for confirmation and signs the older ones off', async () => {
    const fixture = createFloorFixture();
    await ensureParkingFloor(fixture.tx, 'org-1', NOW);

    const declared = fixture.shiftCreates.filter(
      (shift) => shift.status === ParkingShiftStatus.DECLARED,
    );
    const confirmed = fixture.shiftCreates.filter(
      (shift) => shift.status === ParkingShiftStatus.CONFIRMED,
    );

    expect(declared.length).toBeGreaterThan(0);
    expect(confirmed.length).toBeGreaterThan(declared.length);
    for (const shift of declared) expect(shift.confirmedById).toBeNull();
    for (const shift of confirmed) expect(shift.confirmedById).toBeTruthy();
  });

  it('charges every stay at the cheapest row of the board that covers it', async () => {
    const fixture = createFloorFixture();
    await ensureParkingFloor(fixture.tx, 'org-1', NOW);

    const priced = fixture.sessions.filter((row) => row.feeAmount && row.exitAt);
    expect(priced.length).toBeGreaterThan(200);

    for (const row of priced) {
      const quotes = BOARD.map((plan) =>
        computeParkingFee({
          entryAt: row.entryAt,
          exitAt: row.exitAt as Date,
          vehicleTypeId: row.vehicleTypeId,
          plan: feePlanOf(plan),
          rules: { graceMinutes: 0, roundingMode: ParkingRoundingMode.CEIL },
        }),
      ).filter((fee): fee is number => fee !== null);

      expect(Number(row.feeAmount)).toBe(Math.min(...quotes));
    }

    // Which means the long tail of the board is actually reached, rather than
    // every stay quietly landing on the hourly rate.
    const plans = new Set(priced.map((row) => row.ratePlanName));
    expect(plans.has('Hourly')).toBe(true);
    expect(plans.has('Daily')).toBe(true);
    expect(plans.has('Weekly') || plans.has('Monthly')).toBe(true);
  });

  it('never books an exit that has not happened yet', async () => {
    const fixture = createFloorFixture();
    await ensureParkingFloor(fixture.tx, 'org-1', NOW);

    for (const row of fixture.sessions) {
      expect(row.entryAt.getTime()).toBeLessThanOrEqual(NOW.getTime());
      if (row.exitAt) expect(row.exitAt.getTime()).toBeLessThanOrEqual(NOW.getTime());
      if (row.voidedAt) expect(row.voidedAt.getTime()).toBeLessThanOrEqual(NOW.getTime());
    }
  });

  it('collects an exit on a till that had already opened', async () => {
    const fixture = createFloorFixture();
    await ensureParkingFloor(fixture.tx, 'org-1', NOW);

    const openedAtById = new Map(
      fixture.shiftCreates.map((shift) => [shift.id, shift.openedAt.getTime()]),
    );
    for (const row of fixture.sessions) {
      if (!row.exitAt || !row.exitShiftId) continue;
      expect(row.exitAt.getTime()).toBeGreaterThanOrEqual(
        openedAtById.get(row.exitShiftId) as number,
      );
    }
  });

  it('skips an organization that already has a gate rather than doubling it', async () => {
    const fixture = createFloorFixture();
    (fixture.tx.parkingTerminal.findFirst as jest.Mock).mockResolvedValueOnce({ id: 'existing' });

    await ensureParkingFloor(fixture.tx, 'org-1', NOW);

    expect(fixture.shiftCreates).toHaveLength(0);
    expect(fixture.sessions).toHaveLength(0);
  });
});

function manilaDay(at: Date): string {
  return new Date(at.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

interface RecordedShift {
  id: string;
  terminalId: string;
  attendantId: string;
  openedAt: Date;
  status: ParkingShiftStatus;
  confirmedById: string | null;
  expectedCash: Prisma.Decimal | null;
  declaredCash: Prisma.Decimal | null;
}

interface RecordedSession {
  status: ParkingSessionStatus;
  exitShiftId: string | null;
  entryAt: Date;
  exitAt: Date | null;
  voidedAt: Date | null;
  vehicleTypeId: string;
  feeAmount: Prisma.Decimal | null;
  ratePlanName: string | null;
  voidedById: string | null;
  voidedReason: string | null;
}

type BoardRow = (typeof BOARD)[number];

/** The board row as the fee math wants it, so the spec quotes it the same way. */
function feePlanOf(row: BoardRow): ParkingFeePlan {
  return {
    billingBasis: row.basis,
    increment: row.increment,
    amounts: [
      { vehicleTypeId: 'car', amount: row.car },
      { vehicleTypeId: 'motorcycle', amount: row.motorcycle },
      { vehicleTypeId: 'truck', amount: row.truck },
    ],
    durationTiers: [],
    windowStartMinute: null,
    windowEndMinute: null,
    overtimeAmounts: [],
  };
}

const BOARD = [
  { id: 'plan-hourly', name: 'Hourly', basis: ParkingBillingBasis.PER_HOUR, increment: 1, car: 50, motorcycle: 30, truck: 80 },
  { id: 'plan-daily', name: 'Daily', basis: ParkingBillingBasis.PER_DAY, increment: 1, car: 400, motorcycle: 250, truck: 600 },
  { id: 'plan-weekly', name: 'Weekly', basis: ParkingBillingBasis.PER_DAY, increment: 7, car: 2000, motorcycle: 1200, truck: 3000 },
  { id: 'plan-monthly', name: 'Monthly', basis: ParkingBillingBasis.PER_DAY, increment: 30, car: 6000, motorcycle: 3500, truck: 9000 },
];

function createFloorFixture(): {
  tx: Tx;
  maxConcurrentTerminalCreates: () => number;
  shiftCreates: RecordedShift[];
  sessions: RecordedSession[];
} {
  let activeTerminalCreates = 0;
  let maxConcurrentTerminalCreates = 0;
  let shiftSequence = 0;

  const openTerminalIds = new Set<string>();
  const shiftCreates: RecordedShift[] = [];
  const sessions: RecordedSession[] = [];

  const parkingTerminal = {
    findFirst: jest.fn().mockResolvedValue(null),
    create: jest.fn(async ({ data }: { data: { name: string } }) => {
      activeTerminalCreates += 1;
      maxConcurrentTerminalCreates = Math.max(
        maxConcurrentTerminalCreates,
        activeTerminalCreates,
      );
      await Promise.resolve();
      activeTerminalCreates -= 1;

      return { id: data.name === 'Basement Gate' ? 'terminal-basement' : 'terminal-podium' };
    }),
  };

  const parkingShift = {
    create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
      const status = (data.status as ParkingShiftStatus | undefined) ?? ParkingShiftStatus.OPEN;
      const terminalId = data.terminalId as string;
      if (status === ParkingShiftStatus.OPEN && openTerminalIds.has(terminalId)) {
        const error = new Error('Unique constraint failed on the (not available)');
        Object.assign(error, { code: 'P2002' });
        throw error;
      }
      if (status === ParkingShiftStatus.OPEN) openTerminalIds.add(terminalId);

      const id = `shift-${++shiftSequence}`;
      shiftCreates.push({
        id,
        terminalId,
        attendantId: data.attendantId as string,
        openedAt: data.openedAt as Date,
        status,
        confirmedById: (data.confirmedById as string | null) ?? null,
        expectedCash: (data.expectedCash as Prisma.Decimal | null) ?? null,
        declaredCash: (data.declaredCash as Prisma.Decimal | null) ?? null,
      });
      return { id };
    }),
  };

  const tx = {
    parkingTerminal,
    parkingShift,
    parkingSession: {
      createMany: jest.fn(({ data }: { data: Record<string, unknown>[] }) => {
        for (const row of data) {
          sessions.push({
            status: row.status as ParkingSessionStatus,
            exitShiftId: (row.exitShiftId as string | null) ?? null,
            entryAt: row.entryAt as Date,
            exitAt: (row.exitAt as Date | null) ?? null,
            voidedAt: (row.voidedAt as Date | null) ?? null,
            vehicleTypeId: row.vehicleTypeId as string,
            feeAmount: (row.feeAmount as Prisma.Decimal | null) ?? null,
            ratePlanName: (row.ratePlanName as string | null) ?? null,
            voidedById: (row.voidedById as string | null) ?? null,
            voidedReason: (row.voidedReason as string | null) ?? null,
          });
        }
        return { count: data.length };
      }),
    },
    property: {
      findFirst: jest.fn().mockResolvedValue({ id: 'property-1', name: 'Brickstone' }),
    },
    member: {
      findMany: jest.fn(({ where }: { where: { role?: unknown } }) =>
        typeof where.role === 'string'
          ? [{ userId: 'attendant-1' }, { userId: 'attendant-2' }, { userId: 'attendant-3' }]
          : [{ userId: 'owner-1' }, { userId: 'admin-1' }],
      ),
    },
    parkingRules: {
      findUnique: jest.fn().mockResolvedValue({
        defaultTransientRatePlanId: 'plan-hourly',
        graceMinutes: 0,
        roundingMode: ParkingRoundingMode.CEIL,
      }),
    },
    ratePlan: {
      findMany: jest.fn().mockResolvedValue(
        BOARD.map((row) => ({
          id: row.id,
          name: row.name,
          billingBasis: row.basis,
          increment: row.increment,
          windowStartMinute: null,
          windowEndMinute: null,
          amounts: [
            { vehicleTypeId: 'car', amount: new Prisma.Decimal(row.car) },
            { vehicleTypeId: 'motorcycle', amount: new Prisma.Decimal(row.motorcycle) },
            { vehicleTypeId: 'truck', amount: new Prisma.Decimal(row.truck) },
          ],
          durationTiers: [],
          overtimeAmounts: [],
        })),
      ),
    },
    vehicleType: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'car', name: 'Car' },
        { id: 'truck', name: 'Truck' },
        { id: 'motorcycle', name: 'Motorcycle' },
      ]),
    },
  } as unknown as Tx;

  return {
    tx,
    maxConcurrentTerminalCreates: () => maxConcurrentTerminalCreates,
    shiftCreates,
    sessions,
  };
}
