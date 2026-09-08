import {
  ParkingBillingBasis,
  ParkingRoundingMode,
  ParkingShiftStatus,
  Prisma,
} from '@prisma/client';

import { ensureParkingFloor } from '../../../prisma/seeds/parking-floor';
import { Tx } from '../../../prisma/seeds/support';

describe('parking floor production seed', () => {
  it('keeps one open shift per terminal and serializes transaction queries', async () => {
    const fixture = createFloorFixture();

    await expect(
      ensureParkingFloor(fixture.tx, 'org-1', new Date('2026-09-08T00:00:00.000Z')),
    ).resolves.toBeUndefined();

    expect(fixture.maxConcurrentTerminalCreates()).toBe(1);
    expect(
      fixture.shiftCreates
        .filter(({ terminalId }) => terminalId === 'terminal-basement')
        .map(({ status }) => status),
    ).toEqual([ParkingShiftStatus.OPEN, ParkingShiftStatus.DECLARED]);
  });
});

function createFloorFixture(): {
  tx: Tx;
  maxConcurrentTerminalCreates: () => number;
  shiftCreates: Array<{ terminalId: string; status: ParkingShiftStatus }>;
} {
  let activeTerminalCreates = 0;
  let maxConcurrentTerminalCreates = 0;
  let sessionSequence = 0;
  let shiftSequence = 0;

  const openTerminalIds = new Set<string>();
  const shifts = new Map<string, { terminalId: string; status: ParkingShiftStatus }>();
  const shiftCreates: Array<{ terminalId: string; status: ParkingShiftStatus }> = [];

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

      return {
        id: data.name === 'Basement Gate' ? 'terminal-basement' : 'terminal-podium',
        name: data.name,
      };
    }),
  };

  const parkingShift = {
    create: jest.fn(
      ({
        data,
      }: {
        data: { terminalId: string; status?: ParkingShiftStatus };
      }) => {
        const status = data.status ?? ParkingShiftStatus.OPEN;
        if (status === ParkingShiftStatus.OPEN && openTerminalIds.has(data.terminalId)) {
          const error = new Error('Unique constraint failed on the (not available)');
          Object.assign(error, { code: 'P2002' });
          throw error;
        }

        const id = `shift-${++shiftSequence}`;
        if (status === ParkingShiftStatus.OPEN) openTerminalIds.add(data.terminalId);
        shifts.set(id, { terminalId: data.terminalId, status });
        shiftCreates.push({ terminalId: data.terminalId, status });
        return { id };
      },
    ),
    update: jest.fn(
      ({
        where,
        data,
      }: {
        where: { id: string };
        data: { status?: ParkingShiftStatus };
      }) => {
        const shift = shifts.get(where.id);
        if (!shift) throw new Error(`Unknown shift ${where.id}`);

        const status = data.status ?? shift.status;
        if (
          shift.status === ParkingShiftStatus.OPEN &&
          status !== ParkingShiftStatus.OPEN
        ) {
          openTerminalIds.delete(shift.terminalId);
        }
        shifts.set(where.id, { ...shift, status });
        return { id: where.id };
      },
    ),
  };

  const member = {
    findFirst: jest
      .fn()
      .mockResolvedValueOnce({ userId: 'attendant-1' })
      .mockResolvedValueOnce({ userId: 'admin-1' }),
  };

  const tx = {
    parkingTerminal,
    parkingShift,
    parkingSession: {
      create: jest.fn().mockImplementation(() => ({ id: `session-${++sessionSequence}` })),
    },
    property: {
      findFirst: jest.fn().mockResolvedValue({ id: 'property-1', name: 'Brickstone' }),
    },
    member,
    parkingRules: {
      findUnique: jest.fn().mockResolvedValue({
        defaultTransientRatePlanId: 'plan-1',
        graceMinutes: 15,
        roundingMode: ParkingRoundingMode.CEIL,
      }),
    },
    ratePlan: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'plan-1',
        name: 'Default',
        billingBasis: ParkingBillingBasis.PER_HOUR,
        increment: 1,
        amounts: [
          { vehicleTypeId: 'car', amount: new Prisma.Decimal(20) },
          { vehicleTypeId: 'truck', amount: new Prisma.Decimal(40) },
          { vehicleTypeId: 'motorcycle', amount: new Prisma.Decimal(10) },
        ],
        durationTiers: [],
        windowStartMinute: null,
        windowEndMinute: null,
        overtimeAmounts: [],
      }),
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
  };
}
