import { Prisma } from '@prisma/client';

import { MANILA_OFFSET_MS } from '../../common/utils/date.util';

const HOURS_IN_DAY = 24;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Whole hours Manila runs ahead of UTC. Stay timestamps hold UTC, so the
 * aggregate adds this before reading the hour: the same fixed offset
 * revenue trends uses to find a stay's Manila day.
 */
const MANILA_OFFSET_HOURS = MANILA_OFFSET_MS / HOUR_MS;

export interface ParkingPeakHour {
  /** Manila clock hour, 0 to 23. */
  hour: number;
  /** Stays that came in during this hour. */
  arrivals: number;
  /** Stays that left during this hour. */
  exits: number;
}

export interface ParkingPeakHours {
  from: string;
  to: string;
  /** Sum of `hours[].arrivals`. */
  arrivals: number;
  /** Sum of `hours[].exits`. */
  exits: number;
  /** All 24 hours in order, including quiet ones. */
  hours: ParkingPeakHour[];
}

/** One row of the aggregate: how many stays arrived or left in one Manila hour. */
export interface ParkingHourCount {
  kind: 'arrival' | 'exit';
  hour: number;
  stays: number;
}

export interface ParkingHourCountFilter {
  organizationId: string;
  /** Half-open instant window, `[start, end)`. */
  start: Date;
  end: Date;
  terminalId?: string;
  propertyId?: string;
  /** The caller's property limits, or null for every property. */
  scopePropertyIds: readonly string[] | null;
}

/**
 * Arrivals by the hour of `entry_at`, exits by the hour of `exit_at`, each
 * counted only when that instant falls in the window. Voided stays are left
 * out. An open stay has no exit, so it only arrives. A pass-covered stay is an
 * ordinary paid stay here.
 *
 * The organization filter repeats what RLS already enforces, so the query
 * stays correct on a connection that bypasses RLS.
 */
export function parkingHourCountsSql(filter: ParkingHourCountFilter): Prisma.Sql {
  const where = Prisma.join(stayConditions(filter), ' AND ');
  const start = utcTimestamp(filter.start.toISOString());
  const end = utcTimestamp(filter.end.toISOString());

  return Prisma.sql`
    SELECT 'arrival' AS kind, ${manilaHour(Prisma.sql`s.entry_at`)} AS hour, COUNT(*)::int AS stays
    FROM parking_sessions s
    WHERE ${where} AND s.entry_at >= ${start} AND s.entry_at < ${end}
    GROUP BY 2
    UNION ALL
    SELECT 'exit' AS kind, ${manilaHour(Prisma.sql`s.exit_at`)} AS hour, COUNT(*)::int AS stays
    FROM parking_sessions s
    WHERE ${where} AND s.exit_at >= ${start} AND s.exit_at < ${end}
    GROUP BY 2
  `;
}

/** Every hour of the day, quiet ones at zero, with the window's totals. */
export function buildParkingPeakHours(
  counts: readonly ParkingHourCount[],
  window: { from: string; to: string },
): ParkingPeakHours {
  const hours: ParkingPeakHour[] = Array.from({ length: HOURS_IN_DAY }, (_, hour) => ({ hour, arrivals: 0, exits: 0 }));

  for (const count of counts) {
    const slot = hours[count.hour];
    if (!slot) continue;
    if (count.kind === 'arrival') slot.arrivals += count.stays;
    else slot.exits += count.stays;
  }

  return {
    from: window.from,
    to: window.to,
    arrivals: hours.reduce((sum, slot) => sum + slot.arrivals, 0),
    exits: hours.reduce((sum, slot) => sum + slot.exits, 0),
    hours,
  };
}

function stayConditions(filter: ParkingHourCountFilter): Prisma.Sql[] {
  const conditions = [Prisma.sql`s.organization_id = ${filter.organizationId}`, Prisma.sql`s.status <> 'VOID'`];
  if (filter.terminalId) conditions.push(Prisma.sql`s.terminal_id = ${filter.terminalId}`);
  if (filter.propertyId) conditions.push(atProperties([filter.propertyId]));
  if (filter.scopePropertyIds) conditions.push(atProperties(filter.scopePropertyIds));
  return conditions;
}

/**
 * A stay belongs to the property of its terminal. A subquery rather than a join:
 * an organization has a handful of terminals, so Postgres hashes them once
 * instead of looking a terminal up for every stay.
 */
function atProperties(propertyIds: readonly string[]): Prisma.Sql {
  if (propertyIds.length === 0) return Prisma.sql`FALSE`;
  return Prisma.sql`s.terminal_id IN (SELECT id FROM parking_terminals WHERE property_id IN (${Prisma.join([...propertyIds])}))`;
}

/**
 * The columns are `timestamp without time zone` holding UTC. Reading the bound
 * instant as UTC keeps the comparison exact whatever the session time zone is.
 */
function utcTimestamp(iso: string): Prisma.Sql {
  return Prisma.sql`(${iso}::timestamptz AT TIME ZONE 'UTC')`;
}

function manilaHour(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXTRACT(HOUR FROM ${column} + make_interval(hours => ${MANILA_OFFSET_HOURS}::int))::int`;
}
