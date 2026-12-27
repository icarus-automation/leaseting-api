import { Prisma } from '@prisma/client';

import { manilaTimeSql } from '../../common/utils/sql.util';
import { ParkingStayWindow, inWindowSql, stayConditionsSql } from './parking-stay-sql.util';

const HOURS_IN_DAY = 24;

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

/**
 * Arrivals by the hour of `entry_at`, exits by the hour of `exit_at`, each
 * counted only when that instant falls in the window. Voided stays are left
 * out. An open stay has no exit, so it only arrives. A pass-covered stay is an
 * ordinary paid stay here.
 */
export function parkingHourCountsSql(filter: ParkingStayWindow): Prisma.Sql {
  const where = Prisma.join([...stayConditionsSql(filter), Prisma.sql`s.status <> 'VOID'`], ' AND ');

  return Prisma.sql`
    SELECT 'arrival' AS kind, ${manilaHour(Prisma.sql`s.entry_at`)} AS hour, COUNT(*)::int AS stays
    FROM parking_sessions s
    WHERE ${where} AND ${inWindowSql(Prisma.sql`s.entry_at`, filter)}
    GROUP BY 2
    UNION ALL
    SELECT 'exit' AS kind, ${manilaHour(Prisma.sql`s.exit_at`)} AS hour, COUNT(*)::int AS stays
    FROM parking_sessions s
    WHERE ${where} AND ${inWindowSql(Prisma.sql`s.exit_at`, filter)}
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

function manilaHour(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXTRACT(HOUR FROM ${manilaTimeSql(column)})::int`;
}
