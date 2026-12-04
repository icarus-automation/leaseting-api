import { ParkingSessionStatus, Prisma } from '@prisma/client';

import type { PropertyScope } from '../../core/auth/property-scope';

/**
 * Instants from `gte`, up to but not including `lt`. With no `lt` the window
 * runs to now, which is how Parking Overview reads "today".
 */
export interface ParkingInstantWindow {
  gte: Date;
  lt?: Date;
}

/** The overview's terminal and property pickers, as a filter on a stay. */
export type ParkingStayFilter = Pick<Prisma.ParkingSessionWhereInput, 'terminalId' | 'terminal'>;

/**
 * Paid exits in the window: the stays Parking Overview counts as collected,
 * cash and non-cash. Their fee sum over today is its "Collected today".
 */
export function paidExitsWhere(
  scope: PropertyScope,
  window: ParkingInstantWindow,
  filter: ParkingStayFilter = {},
): Prisma.ParkingSessionWhereInput {
  return scope.parkingSessionWhere({ status: ParkingSessionStatus.PAID, exitAt: window, ...filter });
}

/** Stays voided in the window. A void never took any money. */
export function voidedStaysWhere(
  scope: PropertyScope,
  window: ParkingInstantWindow,
  filter: ParkingStayFilter = {},
): Prisma.ParkingSessionWhereInput {
  return scope.parkingSessionWhere({ status: ParkingSessionStatus.VOID, voidedAt: window, ...filter });
}

/**
 * Pass payments the parking revenue counts: passes in scope, on one property,
 * or taken on one terminal's shifts. Date them by `createdAt`.
 */
export function passPaymentsWhere(
  scope: PropertyScope,
  filter: { propertyId?: string; terminalId?: string },
): Prisma.ParkingPassPaymentWhereInput {
  return {
    pass: scope.parkingPassWhere(filter.propertyId ? { propertyId: filter.propertyId } : {}),
    ...(filter.terminalId && { shift: { terminalId: filter.terminalId } }),
  };
}
