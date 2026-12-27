import { ParkingSessionStatus, Prisma } from '@prisma/client';
import { z } from 'zod';

import { OPEN_STAY } from '../../../parking-operations/open-stay.const';
import { paidExitsWhere, voidedStaysWhere } from '../../../parking-overview/parking-collections.util';
import { paymentMethodWithDestination } from '../../../reports/report-format.util';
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

const STAY_STATUSES = ['paid', 'voided', 'in_park', 'all'] as const;
type StayStatus = (typeof STAY_STATUSES)[number];

const STATUS_LABEL: Record<ParkingSessionStatus, string> = {
  [ParkingSessionStatus.OPEN]: 'In park',
  [ParkingSessionStatus.PAID]: 'Paid',
  [ParkingSessionStatus.VOID]: 'Voided',
};

const STATUS_PHRASE: Record<StayStatus, string> = {
  paid: 'paid exits',
  voided: 'voided stays',
  in_park: 'vehicles in the park now',
  all: 'every stay',
};

const params = z.object({
  ...parkingWindowParams,
  status: z.enum(STAY_STATUSES).default('paid').catch('paid'),
  plate: z.string().trim().min(1).max(20).optional().catch(undefined),
  /** Only stays the attendant charged on another plan than the best rate. */
  planSwitched: z.boolean().optional().catch(undefined),
});

type Params = z.infer<typeof params>;

/**
 * Parking stays, one row each: exits paid in the window by default, with the
 * fee and how it was paid. In-park stays are the vehicles there now, whatever
 * the window says.
 */
export const parkingSessionsDataset = defineDataset({
  id: 'parking_sessions',
  permission: 'parking:view',
  title: 'Parking Stays',
  summary:
    'Individual parking stays at the gate, one row each: plate, ticket, terminal, vehicle type, ' +
    'entry and exit time, rate plan, the exit fee and how it was paid (cash or online), voids ' +
    'with their reason. Use for exit payment lists, "which cars are parked now", a plate\'s ' +
    'visits, voided tickets, or rate plans switched at Vehicle Out. For totals use parking_summary.',
  paramsDoc:
    `${PARKING_WINDOW_DOC}, status (paid | voided | in_park | all; defaults to paid), plate, ` +
    'planSwitched (true for stays charged on another plan than the best rate at Vehicle Out)',
  params,
  columns: [
    { id: 'plateNumber', header: 'Plate', kind: 'text' },
    { id: 'ticketCode', header: 'Ticket', kind: 'text' },
    { id: 'status', header: 'Status', kind: 'text', hint: 'In park, Paid or Voided' },
    { id: 'entryAt', header: 'Entry', kind: 'text' },
    { id: 'exitAt', header: 'Exit', kind: 'text' },
    { id: 'terminalName', header: 'Terminal', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'vehicleType', header: 'Vehicle', kind: 'text' },
    { id: 'ratePlan', header: 'Rate Plan', kind: 'text' },
    {
      id: 'planSwitched',
      header: 'Plan Switched',
      kind: 'text',
      hint: 'Yes when the attendant charged another plan than the best rate',
    },
    { id: 'fee', header: 'Fee', kind: 'money' },
    { id: 'method', header: 'Paid By', kind: 'text' },
    { id: 'attendant', header: 'Attendant', kind: 'text', hint: 'who let the vehicle out' },
    { id: 'voidReason', header: 'Void Reason', kind: 'text' },
  ],
  defaultColumns: [
    'plateNumber',
    'status',
    'entryAt',
    'exitAt',
    'terminalName',
    'ratePlan',
    'planSwitched',
    'fee',
    'method',
    'attendant',
  ],

  describe: (filters) => [
    STATUS_PHRASE[filters.status],
    ...(filters.status === 'in_park' ? [] : describeParkingWindow(resolveParkingWindow(filters), filters.propertyId)),
    filters.plate ? `plate ${filters.plate}` : null,
    filters.planSwitched ? 'plan switched at Vehicle Out' : null,
  ].filter((phrase) => phrase !== null),

  async fetch({ client, propertyScope }, filters, limit) {
    const stays = await client.parkingSession.findMany({
      where: staysWhere(propertyScope, filters),
      orderBy: filters.status === 'in_park' ? { entryAt: 'asc' } : { updatedAt: 'desc' },
      take: limit,
      select: {
        plateNumber: true,
        ticketCode: true,
        status: true,
        entryAt: true,
        exitAt: true,
        ratePlanName: true,
        ratePlanOverridden: true,
        feeAmount: true,
        paymentMethod: true,
        paymentDestinationName: true,
        voidedReason: true,
        terminal: { select: { name: true, property: { select: { name: true } } } },
        vehicleType: { select: { name: true } },
        exitAttendant: { select: { name: true } },
      },
    });

    return stays.map((stay) => ({
      plateNumber: stay.plateNumber,
      ticketCode: stay.ticketCode,
      status: STATUS_LABEL[stay.status],
      entryAt: manilaDateTime(stay.entryAt),
      exitAt: stay.exitAt ? manilaDateTime(stay.exitAt) : null,
      terminalName: stay.terminal.name,
      propertyName: stay.terminal.property.name,
      vehicleType: stay.vehicleType.name,
      ratePlan: stay.ratePlanName,
      planSwitched: stay.ratePlanOverridden ? 'Yes' : null,
      fee: stay.status === ParkingSessionStatus.PAID ? toNumber(stay.feeAmount) : null,
      method: stay.status === ParkingSessionStatus.PAID ? paymentMethodWithDestination(stay.paymentMethod, stay.paymentDestinationName) : null,
      attendant: stay.exitAttendant?.name ?? null,
      voidReason: stay.voidedReason,
    }));
  },
});

function staysWhere(
  scope: Parameters<typeof paidExitsWhere>[0],
  filters: Params,
): Prisma.ParkingSessionWhereInput {
  const window = resolveParkingWindow(filters);
  const property = parkingPropertyFilter(filters.propertyId);
  const plate = filters.plate ? { plateNumber: { contains: filters.plate, mode: 'insensitive' as const } } : {};
  const inPark = scope.parkingSessionWhere({ ...OPEN_STAY, ...property });

  const byStatus: Record<StayStatus, Prisma.ParkingSessionWhereInput> = {
    paid: paidExitsWhere(scope, window.range, property),
    voided: voidedStaysWhere(scope, window.range, property),
    in_park: inPark,
    all: {
      OR: [
        paidExitsWhere(scope, window.range, property),
        voidedStaysWhere(scope, window.range, property),
        { AND: [inPark, { entryAt: window.range }] },
      ],
    },
  };
  const switched = filters.planSwitched ? { ratePlanOverridden: true } : {};
  return { AND: [byStatus[filters.status], plate, switched] };
}
