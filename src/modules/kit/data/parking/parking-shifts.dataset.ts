import { ParkingShiftStatus, Prisma } from '@prisma/client';
import { z } from 'zod';

import { NO_NON_CASH, loadRunningCash, loadShiftNonCash } from '../../../parking-operations/shift-cash.util';
import { toNumber } from '../dataset-format.util';
import { defineDataset } from '../dataset.types';
import { manilaDateTime } from './parking-time.util';
import {
  PARKING_WINDOW_DOC,
  describeParkingWindow,
  parkingPropertyFilter,
  parkingWindowParams,
  resolveParkingWindow,
} from './parking-window';

/** As Parking Overview labels a shift: a declared shift waits for the supervisor's count. */
const STATUS_LABEL: Record<ParkingShiftStatus, string> = {
  [ParkingShiftStatus.OPEN]: 'Open',
  [ParkingShiftStatus.DECLARED]: 'Awaiting verify',
  [ParkingShiftStatus.CONFIRMED]: 'Verified',
};

const SHIFT_STATUSES = ['all', 'open', 'awaiting_verify', 'verified'] as const;
type ShiftStatusFilter = (typeof SHIFT_STATUSES)[number];

const STATUS_FILTER: Record<ShiftStatusFilter, ParkingShiftStatus | undefined> = {
  all: undefined,
  open: ParkingShiftStatus.OPEN,
  awaiting_verify: ParkingShiftStatus.DECLARED,
  verified: ParkingShiftStatus.CONFIRMED,
};

const STATUS_PHRASE: Record<ShiftStatusFilter, string> = {
  all: 'parking shifts',
  open: 'open shifts',
  awaiting_verify: 'shifts awaiting verify',
  verified: 'verified shifts',
};

const params = z.object({
  ...parkingWindowParams,
  status: z.enum(SHIFT_STATUSES).default('all').catch('all'),
});

/**
 * Attendant shifts opened in the window, with their cash as Parking Overview
 * shows it: an open shift's expected cash is the running drawer, a declared
 * one's is fixed at its declaration.
 */
export const parkingShiftsDataset = defineDataset({
  id: 'parking_shifts',
  permission: 'parking:view',
  title: 'Parking Shifts',
  summary:
    'Attendant shifts at the parking terminals, one row each: terminal, attendant, status ' +
    '(Open, Awaiting verify, Verified), expected cash in the drawer, the cash the attendant ' +
    'declared and its variance, the cash the supervisor received, and non-cash exit fees. Use ' +
    'for shift totals, cash variances, "which shifts need verifying", attendant collections.',
  paramsDoc: `${PARKING_WINDOW_DOC}, status (all | open | awaiting_verify | verified; defaults to all)`,
  params,
  columns: [
    { id: 'openedAt', header: 'Opened', kind: 'text' },
    { id: 'terminalName', header: 'Terminal', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'attendant', header: 'Attendant', kind: 'text' },
    { id: 'status', header: 'Status', kind: 'text', hint: 'Open, Awaiting verify or Verified' },
    { id: 'expectedCash', header: 'Expected Cash', kind: 'money', hint: 'the running drawer while open' },
    { id: 'declaredCash', header: 'Declared Cash', kind: 'money' },
    { id: 'variance', header: 'Variance', kind: 'money', hint: 'declared less expected' },
    { id: 'receivedCash', header: 'Received Cash', kind: 'money', hint: 'counted by the supervisor' },
    { id: 'nonCash', header: 'Non-cash', kind: 'money', hint: 'exit fees paid online on this shift' },
  ],
  defaultColumns: [
    'openedAt',
    'terminalName',
    'attendant',
    'status',
    'expectedCash',
    'declaredCash',
    'variance',
    'receivedCash',
    'nonCash',
  ],

  describe: (filters) => [
    STATUS_PHRASE[filters.status],
    ...describeParkingWindow(resolveParkingWindow(filters), filters.propertyId),
  ],

  async fetch({ client, propertyScope }, filters, limit) {
    const window = resolveParkingWindow(filters);
    const status = STATUS_FILTER[filters.status];
    const shifts = await client.parkingShift.findMany({
      where: propertyScope.parkingShiftWhere({
        openedAt: window.range,
        ...(status && { status }),
        ...parkingPropertyFilter(filters.propertyId),
      }),
      orderBy: { openedAt: 'desc' },
      take: limit,
      select: {
        id: true,
        status: true,
        openedAt: true,
        expectedCash: true,
        declaredCash: true,
        receivedCash: true,
        terminal: { select: { name: true, property: { select: { name: true } } } },
        attendant: { select: { name: true } },
      },
    });

    const ids = shifts.map((shift) => shift.id);
    const openIds = shifts.filter((shift) => shift.status === ParkingShiftStatus.OPEN).map((shift) => shift.id);
    const [running, nonCash] = await Promise.all([loadRunningCash(client, openIds), loadShiftNonCash(client, ids)]);

    return shifts.map((shift) => {
      const expected: Prisma.Decimal | null = shift.expectedCash ?? running.get(shift.id) ?? null;
      return {
        openedAt: manilaDateTime(shift.openedAt),
        terminalName: shift.terminal.name,
        propertyName: shift.terminal.property.name,
        attendant: shift.attendant.name,
        status: STATUS_LABEL[shift.status],
        expectedCash: toNumber(expected),
        declaredCash: toNumber(shift.declaredCash),
        variance: shift.declaredCash && expected ? toNumber(shift.declaredCash.minus(expected)) : null,
        receivedCash: toNumber(shift.receivedCash),
        nonCash: Number((nonCash.get(shift.id) ?? NO_NON_CASH).nonCashTotal),
      };
    });
  },
});
