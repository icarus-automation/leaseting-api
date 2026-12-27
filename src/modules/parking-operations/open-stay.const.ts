import { ParkingSessionStatus, Prisma } from '@prisma/client';

/**
 * A stay still in the park. The status decides it; the two empty dates, which only an exit and
 * a void ever set, are repeated so Postgres can use parking_sessions_open_idx. Under row level
 * security it cannot search an index by an enum column, so the status alone reads every stay.
 */
export const OPEN_STAY = {
  status: ParkingSessionStatus.OPEN,
  exitAt: null,
  voidedAt: null,
} as const satisfies Prisma.ParkingSessionWhereInput;
